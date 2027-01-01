import { isDeepStrictEqual } from "node:util";
import { Fault, ensure } from "../core/protocol.js";
import { cautions, oneHop, select, type Candidate } from "../core/select.js";
import { clip } from "../core/text.js";
import { Resolver, type RequestScope } from "../scope/resolve.js";
import { queryLifetime, rememberRead } from "../state/session.js";
import { section, type Note } from "../vault/markdown.js";
import { catalogFor } from "../core/freshness.js";
import { handoffList } from "../vault/handoff.js";
import { successor } from "../vault/archive.js";
import { current } from "../vault/scan.js";
import { checks, page } from "./page.js";
import type { Read, Recall, Search } from "./schema.js";

type Meta = Record<string, unknown>;
interface Snapshot {
  key: string;
  expires: number;
  path: string;
  text: string;
  complete: boolean;
  proof: string;
  dependencies: { id: string; path: string; text: string }[];
}
// Short revisions are display keys. Keep the original strings (validated
// UTF-8), paths and same-scope case notes in this server process only.
class Reads {
  private readonly entries = new Map<string, Snapshot>();
  keep(scope: RequestScope, n: Note, all: Note[], complete: boolean, now: number) {
    const id = scope.context + "/" + n.id;
    for (const [k, value] of this.entries) if (value.expires <= now) this.entries.delete(k);
    const dependencies = all
      .filter((other) => oneHop(n, other))
      .map(({ id, path, text }) => ({ id, path, text }));
    // A focused reread must not erase a prior complete read of these exact
    // bytes. Conversely no number of partial reads proves full coverage.
    const previous = this.get(scope, n.id, now);
    if (
      !complete &&
      previous?.complete &&
      previous.path === n.path &&
      previous.text === n.text &&
      previous.proof === n.assessment?.proof &&
      isDeepStrictEqual(previous.dependencies, dependencies)
    )
      return;
    this.entries.delete(id);
    if (this.entries.size >= 256) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id, {
      key: scope.binding.key,
      expires: scope.session?.expires ?? now + queryLifetime,
      path: n.path,
      text: n.text,
      complete,
      proof: n.assessment?.proof ?? "",
      dependencies,
    });
  }
  get(scope: RequestScope, id: string, now: number) {
    const saved = this.entries.get(scope.context + "/" + id);
    if (saved && saved.key === scope.binding.key && saved.expires > now) return saved;
  }
}

export class ReadService {
  readonly reads = new Reads();
  constructor(readonly resolver: Resolver) {}
  async recall(input: Recall, meta: Meta = {}, now = Date.now()) {
    const scope = this.resolver.resolve(input, meta, now);
    const catalog = await catalogFor(scope.binding, now);
    const paths = input.paths ? [...new Set(input.paths)].sort() : undefined;
    const items = select(catalog.notes, now, { task: input.task, paths });
    return page({
      scope,
      catalog,
      items,
      handoffs:
        input.task || paths ? undefined : handoffList(scope.binding, now).active.map((e) => e.data),
      conditions: ["recall", input.task, paths],
      limit: 300,
      cursor: input.cursor,
      now,
    });
  }
  async search(input: Search, meta: Meta = {}, now = Date.now()) {
    const { mode = "lookup", query, kind, limit = 5, cursor } = input;
    ensure(mode !== "lookup" || !!query, "lookup には query が必要です。");
    const scope = this.resolver.resolve(input, meta, now);
    const catalog = await catalogFor(scope.binding, now);
    const items = select(
      catalog.notes,
      now,
      { task: query, follow: false },
      mode === "inventory",
    ).filter((c) => {
      if (kind && c.note.kind !== kind) return false;
      if (query && !c.order) return false;
      if (mode === "conflicts") return !!c.conflicts.length;
      if (mode === "stale") return !!checks(c).length;
      return true;
    });
    return page({
      scope,
      catalog,
      items,
      conditions: ["search", mode, query, kind, limit],
      limit,
      cursor,
      now,
    });
  }
  async read(input: Read, meta: Meta = {}, now = Date.now()) {
    const scope = this.resolver.resolve(input, meta, now);
    const { notes } = await catalogFor(scope.binding, now);
    const all = select(notes, now, {}, input.purpose === "curation");
    let match = all.find((c) => c.note.id === input.id);
    if (!match && !notes.some((n) => n.id === input.id)) {
      const target = await successor(
        scope.binding,
        all.map((c) => c.note),
        input.id,
      );
      if (target) match = all.find((c) => c.note === target);
    }
    if (!match) throw new Fault("not_available", "この範囲では取得できません。");
    const result = readResult(scope.context, input, match, all, now);
    if (!("text" in result)) return result;
    const n = match.note;
    if (scope.session)
      await rememberRead(scope.binding.settings, scope.session, n.id, n.revision, now);
    this.reads.keep(scope, n, notes, input.section === undefined, now);
    return result;
  }
}

function readResult(context: string, input: Read, match: Candidate, all: Candidate[], now: number) {
  const n = match.note;
  if (input.revision && input.revision !== n.revision)
    throw new Fault("changed", "版が変わりました。原文を再取得してください。");
  const text = input.section === undefined ? n.text : section(n.body, n.heads, input.section);
  if (text === undefined) throw new Fault("not_available", "一意な ATX 見出しを指定してください。");
  const related = all
    .filter((c) => oneHop(n, c.note) || oneHop(c.note, n) || match.conflicts.includes(c.note.id))
    .slice(0, 2)
    .map((c) => ({ id: c.note.id, title: clip(c.note.title, 240), warnings: cautions(c) }));
  const exceptions = section(n.body, n.heads, "例外");
  const result = {
    status: "ok",
    context,
    id: n.id,
    replaced_from: n.id !== input.id ? input.id : undefined,
    title: n.title,
    path: n.path,
    scope: n.scope,
    kind: n.kind,
    text,
    section: input.section,
    revision: n.revision,
    sources: n.sources,
    memory_status: n.status,
    memory_review: n.review ?? null,
    changed_sources: n.assessment?.changed,
    missing_sources: n.assessment?.missing,
    unverified_reasons: n.assessment?.unknown,
    freshness: n.freshness,
    checks: checks(match),
    warnings: cautions(match),
    in_period: current(n, now),
    exceptions: input.section === "例外" ? undefined : exceptions,
    exceptions_omitted: false,
    related,
  };
  // Do not duplicate a long exceptions section at the expense of the
  // original. A short requested section remains usable in a large note.
  if (result.exceptions && Buffer.byteLength(JSON.stringify(result)) > 65_536) {
    result.exceptions = undefined;
    result.exceptions_omitted = true;
  }
  // A newly stale neighbour must never make an otherwise readable body inaccessible.
  if (result.related.length && Buffer.byteLength(JSON.stringify(result)) > 65_536)
    result.related = [];
  if (Buffer.byteLength(JSON.stringify(result)) > 65_536)
    return {
      status: "too_large",
      context,
      id: n.id,
      revision: n.revision,
      // Even six-byte JSON escapes fit (64 × 160 × 6 plus the envelope).
      headings: n.heads.slice(0, 64).map((h) => clip(h.title, 160)),
      remaining: Math.max(0, n.heads.length - 64),
    };

  return result;
}

// Full reads authorize edits. Apply the exact transport budget including
// multibyte characters, JSON escaping, frontmatter and related metadata.
export function requireReadable(context: string, note: Note, after: Note[], now: number) {
  const all = select(after, now, {}, true);
  const match = all.find((c) => c.note === note);
  ensure(match, "保存後のノートを確認できません。");
  if (!("text" in readResult(context, { id: note.id }, match, all, now)))
    throw new Fault(
      "too_large",
      "保存後の全文を取得できません。ノートを短くするか、内容を分けてください。",
    );
}
