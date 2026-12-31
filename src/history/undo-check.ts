import { basename } from "node:path";
import { Fault, ensure } from "../core/protocol.js";
import { digest, hash } from "../core/text.js";
import { plainDirectory } from "../scope/path.js";
import type { Config } from "../state/config.js";
import { properties, splitMarkdown, headings, temporaryId, parseNote } from "../vault/markdown.js";
import { walk } from "../vault/scan.js";
import { type FileEdit, original } from "./paths.js";

function stop(): never {
  throw new Fault(
    "conflict",
    "取り消すと ID、リンク、後継または根拠の対応が崩れます。関連するノートを確認してください。",
  );
}

async function facts(scope: string, path: string, text: string) {
  const doc = splitMarkdown(text);
  if (!doc) return;
  const meta = await properties(doc.front);
  if (!meta) return;
  const id = typeof meta.memory_id === "string" ? meta.memory_id : temporaryId(scope, path);
  const next = meta.memory_status === "superseded" ? meta.memory_replaced_by : undefined;
  const sources = Array.isArray(meta.memory_sources)
    ? meta.memory_sources.filter((v): v is string => typeof v === "string")
    : [];
  const refs = sources.filter((p) => p.startsWith("note:")).map((p) => p.slice(5));
  const title = headings(doc.body).find((h) => h.level === 1)?.title ?? basename(path, ".md");
  const active =
    path.startsWith(scope + "/Notes/") &&
    !["draft", "retired", "superseded"].includes(String(meta.memory_status));
  return { id, path, title, text, active, refs, next: typeof next === "string" ? next : undefined };
}

export async function inspectUndo(c: Config, scope: string, files: FileEdit[]) {
  const root = c.vault_path;
  const entries = new Map<string, NonNullable<Awaited<ReturnType<typeof facts>>>>();
  for (const folder of ["Notes", "Archive"]) {
    ensure(plainDirectory(root, ...scope.split("/"), folder), "対象フォルダがありません。");
    for (const path of walk(root, scope + "/" + folder)) {
      let text;
      try {
        text = original(root, scope, path);
      } catch (error) {
        if (error instanceof Fault && error.status === "rejected") continue;
        throw error;
      }
      if (!text) continue;
      const node = await facts(scope, path, text);
      if (node) entries.set(path, node);
    }
  }
  const before = new Map(entries);
  const targets = [];
  const touched = new Set<string>();
  for (const f of files) {
    const old = before.get(f.path);
    if ((old?.text ?? null) !== f.before) stop();
    const next = f.after === null ? undefined : await facts(scope, f.path, f.after);
    if (
      f.after !== null &&
      (!next || (next.active && typeof (await parseNote(scope, f.path, f.after)) === "string"))
    )
      stop();
    const item = next ?? old;
    if (!item) stop();
    if (old) touched.add(old.id);
    if (next) {
      touched.add(next.id);
      entries.set(f.path, next);
    } else entries.delete(f.path);
    targets.push({
      id: item.id,
      title: item.title,
      path: f.path,
      before: f.before ? "rev_" + digest(f.before) : undefined,
      after: f.after ? "rev_" + digest(f.after) : undefined,
    });
  }
  const ids = new Map<string, NonNullable<Awaited<ReturnType<typeof facts>>>>();
  for (const entry of entries.values()) {
    if (ids.has(entry.id) && touched.has(entry.id)) stop();
    ids.set(entry.id, entry);
  }
  const lost = [...before.values()].filter(
    (n) => n.active && touched.has(n.id) && !ids.get(n.id)?.active,
  );
  const affected: string[] = [];
  for (const n of entries.values()) {
    if (n.active && n.refs.some((ref) => touched.has(ref))) {
      if (n.refs.some((ref) => lost.some((o) => o.id === ref))) stop();
      affected.push(n.id);
    }
    if (
      n.active &&
      touched.has(n.id) &&
      n.refs.some((ref) => !ids.get(ref)?.active && !before.get(n.path)?.refs.includes(ref))
    )
      stop();
    for (const removed of lost) {
      if (
        n.active &&
        !entries.has(removed.path) &&
        [removed.path.slice(0, -3), basename(removed.path, ".md")].some(
          (link) => n.text.includes("[[" + link + "]]") || n.text.includes("[[" + link + "|"),
        )
      )
        stop();
    }
    let next = n.next;
    const seen = new Set([n.id]);
    while (next) {
      const node = ids.get(next);
      if (!node || seen.has(next) || (!node.next && !node.active)) {
        if (touched.has(next) || [...seen].some((id) => touched.has(id))) stop();
        break;
      }
      seen.add(next);
      next = node.next;
    }
  }
  const signature = hash(
    JSON.stringify([...entries.values()].map((n) => [n.path, hash(n.text)]).sort()),
  );
  return { affected, targets, signature };
}
