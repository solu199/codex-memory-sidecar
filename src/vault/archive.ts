import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { ensure, Fault } from "../core/protocol.js";
import { normalize, hash } from "../core/text.js";
import { original, type FileEdit } from "../history/paths.js";
import type { Binding } from "../scope/binding.js";
import { plainDirectory } from "../scope/path.js";
import { headings, properties, splitMarkdown, type Note } from "./markdown.js";
import { walk, scopeNames } from "./scan.js";

export function permanentId(id: string) {
  return id.startsWith("tmp_") ? "n_" + randomBytes(4).toString("hex") : id;
}
export function openUri(root: string, path: string) {
  return (
    "obsidian://open?vault=" +
    encodeURIComponent(basename(root)) +
    "&file=" +
    encodeURIComponent(path)
  );
}
function conclusion(body: string) {
  const h = headings(body).find((h) => h.level === 1);
  return hash(normalize(h ? body.slice(0, h.start) + body.slice(h.content) : body));
}
interface Entry {
  scope: string;
  id?: string;
  successor?: string;
  status: string;
  proof: string;
  from?: unknown;
  until?: unknown;
  sources: unknown[];
}
export async function archiveIndex(b: Binding, scopes = scopeNames(b)) {
  const root = b.settings.config.vault_path;
  const list: Entry[] = [];
  for (const scope of scopes) {
    for (const sub of ["Notes", "Archive"]) {
      ensure(plainDirectory(root, ...scope.split("/"), sub), "記録の保管先を確認してください。");
      for (const path of walk(root, scope + "/" + sub)) {
        let text;
        try {
          text = original(root, scope, path);
        } catch (error) {
          if (error instanceof Fault && error.status === "rejected") continue;
          throw error;
        }
        const doc = text ? splitMarkdown(text) : undefined;
        if (!doc?.front) continue;
        const m = await properties(doc.front);
        if (!m || (m.memory_status !== "retired" && m.memory_status !== "superseded")) continue;
        list.push({
          scope,
          status: m.memory_status,
          id: typeof m.memory_id === "string" ? m.memory_id : undefined,
          successor: typeof m.memory_replaced_by === "string" ? m.memory_replaced_by : undefined,
          proof:
            typeof m.memory_conclusion === "string" ? m.memory_conclusion : conclusion(doc.body),
          sources: Array.isArray(m.memory_sources) ? m.memory_sources : [],
          from: m.memory_from,
          until: m.memory_until,
        });
      }
    }
  }
  return list;
}
export async function successor(b: Binding, notes: Note[], id: string) {
  const entries = await archiveIndex(b);
  let ref = id,
    scope: string | undefined;
  const seen = new Set<string>();
  while (!seen.has(ref)) {
    seen.add(ref);
    const matches = entries.filter((a) => a.id === ref && (!scope || scope === a.scope));
    const found = notes.find((n) => n.id === ref && n.scope === scope);
    if (!matches.length) return found;
    if (
      found ||
      matches.length !== 1 ||
      matches[0].status !== "superseded" ||
      !matches[0].successor
    )
      return;
    scope = matches[0].scope;
    ref = matches[0].successor;
  }
}
export async function preventRevival(b: Binding, n: Note) {
  const records = await archiveIndex(b, [n.scope]);
  const proof = conclusion(n.body);
  if (
    records.some(
      (a) =>
        a.id === n.id ||
        (a.status === "retired" &&
          a.proof === proof &&
          a.from === n.attributes.memory_from &&
          a.until === n.attributes.memory_until &&
          !n.sources.some((v) => !a.sources.includes(v))),
    )
  )
    throw new Fault(
      "conflict",
      "撤回・統合の記録があります。新しい根拠や異なる条件を確認してください。",
    );
}
export function archive(
  n: Note,
  id: string,
  reason: string,
  change: string,
  extra: string[],
  next?: Note,
) {
  const path = n.scope + "/Archive/" + id + "-" + change + ".md";
  const meta = {
    memory_id: id,
    memory_status: next ? "superseded" : "retired",
    memory_topic: n.topic,
    memory_kind: n.kind ?? undefined,
    memory_replaced_by: next?.id,
    memory_from: n.attributes.memory_from,
    memory_until: n.attributes.memory_until,
    memory_sources: [...new Set([...n.sources, ...extra])],
    memory_conclusion: conclusion(n.body),
    memory_reason: reason,
  };
  const text =
    "---\n" +
    Object.entries(meta)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => k + ": " + JSON.stringify(v))
      .join("\n") +
    "\n---\n# " +
    n.title +
    "\n\n" +
    change +
    "　" +
    reason +
    "\n" +
    (next ? "\n後継　[[" + next.path.slice(0, -3) + "|" + next.title + "]]\n" : "");
  const files: FileEdit[] = [
    { path, before: null, after: text },
    { path: n.path, before: n.text, after: null },
  ];
  return { id, path, text, files };
}
