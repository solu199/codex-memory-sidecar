import { isUtf8 } from "node:buffer";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unavailable } from "../core/protocol.js";
import { cmp, hash } from "../core/text.js";
import { type Binding } from "../scope/binding.js";
import { plainDirectory } from "../scope/path.js";
import { type Note, parseNote } from "./markdown.js";

export interface Catalog {
  duplicates: Set<string>;
  uncertain: Set<string>;
  notes: Note[];
  stamp: string;
  skipped: { invalid: number; duplicate: number; sensitive: number; unreadable: number };
}
export function scopeNames(b: Binding) {
  return ["Projects/" + b.project.id, ...(b.project.shared_read ? ["Shared"] : [])];
}
export function* walk(root: string, relative: string): Generator<string> {
  const entries = readdirSync(join(root, relative), { withFileTypes: true });
  for (const child of entries) {
    if (child.name.startsWith(".") || child.isSymbolicLink()) continue;
    const name = relative + "/" + child.name;
    if (child.isDirectory()) yield* walk(root, name);
    else if (child.isFile() && /\.md$/i.test(child.name)) yield name;
  }
}
function fileStamp(path: string, stat: import("node:fs").BigIntStats) {
  return [path, stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino, stat.nlink, stat.mode].join("\0");
}
export function vaultStamp(b: Binding) {
  const root = b.settings.config.vault_path,
    entries: string[] = [];
  for (const scope of scopeNames(b)) {
    if (!plainDirectory(root, ...scope.split("/"), "Notes")) unavailable();
    for (const path of walk(root, scope + "/Notes"))
      entries.push(fileStamp(path, lstatSync(join(root, path), { bigint: true })));
  }
  return hash(entries.sort().join("\0"));
}
export async function scan(b: Binding, stamps = b.client === "antigravity"): Promise<Catalog> {
  const root = b.settings.config.vault_path;
  const skipped = { invalid: 0, duplicate: 0, sensitive: 0, unreadable: 0 };
  const entries: string[] = [];
  const found: Note[] = [];
  const uncertain = new Set<string>(),
    duplicates = new Set<string>();
  const used = new Map<string, number>();
  for (const scope of scopeNames(b)) {
    if (!plainDirectory(root, ...scope.split("/"), "Notes")) unavailable();
    for (const path of walk(root, scope + "/Notes")) {
      let bytes: Buffer;
      try {
        const file = join(root, path);
        const entry = lstatSync(file, { bigint: true });
        if (stamps) entries.push(fileStamp(path, entry));
        if (!entry.isFile() || entry.nlink > 1n) {
          uncertain.add(scope);
          skipped.unreadable++;
          continue;
        }
        bytes = readFileSync(file);
      } catch {
        uncertain.add(scope);
        skipped.unreadable++;
        continue;
      }
      if (!isUtf8(bytes)) {
        uncertain.add(scope);
        skipped.invalid++;
        continue;
      }
      const result = await parseNote(scope, path, bytes.toString("utf8"));
      if (typeof result === "string") {
        if (result !== "excluded") {
          uncertain.add(scope);
          skipped[result]++;
        }
        continue;
      }
      found.push(result);
      used.set(result.id, (used.get(result.id) ?? 0) + 1);
    }
  }
  const notes = found
    .filter((n) => {
      if (used.get(n.id) === 1) return true;
      duplicates.add(n.id);
      skipped.duplicate++;
      return false;
    })
    .sort((a, b) => cmp(a.id, b.id));
  return { notes, duplicates, uncertain, skipped, stamp: hash(entries.sort().join("\0")) };
}
export function current(n: Note, now: number) {
  return n.from <= now && now < n.until;
}
