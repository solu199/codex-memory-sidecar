import { isUtf8 } from "node:buffer";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { relativeSource } from "../scope/path.js";
import { containsLikelySecret } from "../secret-detection.js";
import { headings } from "../vault/markdown.js";
import { hash } from "./text.js";

export interface LocalSource {
  type: "local";
  path: string;
  heading?: string;
}
export type Source = LocalSource | { type: "external" | "invalid" } | { type: "case"; id: string };
export function source(name: string): Source {
  if (name.startsWith("note:"))
    return /^note:n_[a-z0-9]{8}$/.test(name)
      ? { type: "case", id: name.slice(5) }
      : { type: "invalid" };
  if (/^(?:https?:\/\/\S+|[a-zA-Z][\w-]+:[^/\\\s].*)$/.test(name)) return { type: "external" };
  const idx = name.indexOf("#");
  const path = idx === -1 ? name : name.slice(0, idx);
  if (
    !relativeSource(path) ||
    path
      .split("/")
      .some(
        (p) =>
          /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.ssh|\.netrc|id_rsa|con|aux|prn|nul|com[1-9]|lpt[1-9])$/i.test(
            p,
          ) || /[ .]$|\p{Cc}/u.test(p),
      )
  )
    return { type: "invalid" };
  if (idx === -1) return { type: "local", path };
  const heading = name.slice(idx + 1);
  return /\.md$/i.test(path) && heading.trim() === heading && heading
    ? { type: "local", path, heading }
    : { type: "invalid" };
}
export type Observation = { state: "ok"; text: string } | { state: "missing" | "unavailable" };
export function plainText(bytes: Buffer): Observation {
  if (!isUtf8(bytes) || bytes.includes(0)) return { state: "unavailable" };
  const text = bytes.toString("utf8");
  if (containsLikelySecret(text)) return { state: "unavailable" };
  return { state: "ok", text };
}
export function excerpt(obs: Observation, ref: LocalSource): Observation {
  if (obs.state !== "ok" || !ref.heading) return obs;
  const matching = headings(obs.text).filter((h) => h.title === ref.heading);
  if (!matching.length) return { state: "missing" };
  if (matching.length !== 1) return { state: "unavailable" };
  return { state: "ok", text: obs.text.slice(matching[0].start, matching[0].end) };
}

// Never walk through a junction, symlink or nested project. Keep only a
// metadata signature for the next Antigravity invocation, never source bodies.
function inspectFile(root: string, path: string, parents?: Set<string>) {
  let file = root;
  try {
    const parts = path.split("/");
    for (const [i, name] of parts.entries()) {
      file = join(file, name);
      if (i + 1 < parts.length && parents?.has(file)) continue;
      const st = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!st) return { stamp: "missing" };
      if (st.isSymbolicLink()) return { stamp: "unavailable" };
      if (i + 1 === parts.length) {
        if (!st.isFile() || st.nlink > 1n || st.size > 16_777_216n) return { stamp: "unavailable" };
        return { file, stamp: [st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":") };
      }
      if (!st.isDirectory() || lstatSync(join(file, ".git"), { throwIfNoEntry: false }))
        return { stamp: "unavailable" };
      parents?.add(file);
    }
  } catch {
    /* Permission errors are not deletions. */
  }
  return { stamp: "unavailable" };
}
export function sourceStamp(tree: string, paths: string[]) {
  const values: string[] = [];
  const parents = new Set<string>();
  for (const path of paths) {
    const ref = source(path);
    if (ref.type !== "local" || ref.heading) return;
    values.push(inspectFile(tree, path, parents).stamp);
  }
  return hash(values.join("\0"));
}
export class SourceFiles {
  private readonly files = new Map<string, { value: Observation; stamp: string }>();
  constructor(readonly tree: string) {}
  get(ref: LocalSource): Observation {
    let entry = this.files.get(ref.path);
    if (!entry) {
      const { file, stamp } = inspectFile(this.tree, ref.path);
      let value: Observation = { state: stamp === "missing" ? "missing" : "unavailable" };
      if (file) {
        try {
          const bytes = readFileSync(file);
          if (inspectFile(this.tree, ref.path).stamp === stamp) value = plainText(bytes);
        } catch {
          /* The file can change after enumeration. */
        }
      }
      entry = { value, stamp };
      this.files.set(ref.path, entry);
    }
    return excerpt(entry.value, ref);
  }
  contents() {
    return hash(
      [...this.files.values()]
        .map(({ value }) => (value.state === "ok" ? hash(value.text) : value.state))
        .join("\0"),
    );
  }
  fingerprint() {
    return {
      paths: [...this.files.keys()],
      stamp: hash([...this.files.values()].map((v) => v.stamp).join("\0")),
    };
  }
}
