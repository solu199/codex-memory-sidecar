import { join } from "node:path";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { hash } from "../core/text.js";
import { record } from "../core/protocol.js";
import { ancestor } from "../git/verify.js";
import type { Binding } from "../scope/binding.js";
import { plainDirectory } from "../scope/path.js";
import { containsLikelySecret } from "../secret-detection.js";
import { instant } from "./markdown.js";

export const lifetime = 168 * 60 * 60 * 1000;
export function folder(b: Binding) {
  const w = b.location;
  return [
    "Projects",
    b.project.id,
    "Handoffs",
    hash(w.tree + "\0" + w.gitDir).slice(0, 20),
    hash(w.ref).slice(0, 20),
  ];
}
export interface Handoff {
  request_id: string;
  done: string;
  unknown: string;
  next: string;
  until: string;
}
function listing(b: Binding) {
  const parts = folder(b),
    root = b.settings.config.vault_path;
  if (!plainDirectory(root, ...parts)) return [];
  const dir = join(root, ...parts);
  return readdirSync(dir)
    .filter((name) => /^[a-f0-9]{32}\.md$/.test(name))
    .sort()
    .flatMap((name) => {
      const path = join(dir, name),
        st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!st?.isFile() || st.nlink !== 1n || st.size > 4096n) return [];
      return [{ path, stamp: [name, st.ino, st.size, st.ctimeNs, st.mtimeNs].join(":") }];
    });
}
export function handoffStamp(b: Binding) {
  return hash(
    listing(b)
      .map((e) => e.stamp)
      .join("\0"),
  );
}
export function handoffFile(request: string) {
  return hash(request).slice(0, 32) + ".md";
}
export function handoffList(b: Binding, now: number) {
  const w = b.location;
  const entries = listing(b)
    .flatMap(({ path }) => {
      try {
        const bytes = readFileSync(path);
        if (!isUtf8(bytes)) return [];
        const raw = bytes.toString("utf8");
        if (containsLikelySecret(raw)) return [];
        const match =
          /^---\n([^\n]+)\n---\n# 引き継ぎ\n\n- 完了\u3000([^\n]+)\n- 未確認\u3000([^\n]+)\n- 次の一手\u3000([^\n]+)\n?$/.exec(
            raw.replaceAll("\r\n", "\n"),
          );
        if (
          !match ||
          match.slice(2).some((v) => !v.trim() || Buffer.byteLength(v) > 144 || /[\r\0]/.test(v))
        )
          return [];
        const info: unknown = JSON.parse(match[1]);
        if (!record(info)) return [];
        const { commit, request_id, at, until, ref, order } = info;
        if (
          typeof commit !== "string" ||
          !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ||
          ref !== w.ref ||
          typeof request_id !== "string" ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(request_id) ||
          !path.endsWith(handoffFile(request_id)) ||
          typeof at !== "number" ||
          at > now ||
          typeof until !== "string" ||
          typeof order !== "number"
        )
          return [];
        const expires = instant(until, NaN);
        if (!Number.isFinite(expires) || expires > at + lifetime) return [];
        const data: Handoff = {
          request_id,
          until,
          done: match[2],
          unknown: match[3],
          next: match[4],
        };
        return [{ at, order, path, raw, data, expires, commit }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at || b.order - a.order);
  const active = entries
    .filter(
      (e) =>
        now < e.expires &&
        (e.commit === w.commit || (w.ref !== "HEAD" && ancestor(w.tree, e.commit, w.commit))),
    )
    .slice(0, 2);
  return { active, entries };
}
