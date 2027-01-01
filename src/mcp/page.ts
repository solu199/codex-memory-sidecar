import { Fault, LIST_BYTES } from "../core/protocol.js";
import { clip, hash } from "../core/text.js";
import { cautions, isStale, type Candidate } from "../core/select.js";
import type { RequestScope } from "../scope/resolve.js";
import { current, type Catalog } from "../vault/scan.js";

export function checks(c: Candidate) {
  const n = c.note,
    states: string[] = [];
  if (isStale(n)) states.push(n.freshness!);
  if (n.status === "review" || n.assessment?.warnings.includes("[REVIEW]")) states.push("review");
  if (n.freshness === null && n.sources.length) states.push("unverified");
  return states;
}
function brief(c: Candidate, now: number) {
  const n = c.note;
  const warnings = cautions(c);
  const check = checks(c);
  return {
    id: n.id,
    title: clip(n.title, 384),
    scope: n.scope,
    kind: n.kind ?? undefined,
    topic: n.topic ? clip(n.topic, 128) : undefined,
    alias: n.aliases.length ? clip(n.aliases[0], 128) : undefined,
    memory_status: n.status === "review" ? n.status : undefined,
    period: current(n, now) ? undefined : n.from > now ? "future" : "expired",
    reason: c.order ? c.reason : undefined,
    matches: c.matches.length ? c.matches.slice(0, 5).map((x) => clip(x, 128)) : undefined,
    warnings: warnings.length ? warnings : undefined,
    checks: check.length ? check : undefined,
    freshness: n.freshness ?? undefined,
    conflicts: c.conflicts.length ? c.conflicts.slice(0, 5) : undefined,
    conflict_count: c.conflicts.length || undefined,
  };
}

interface Page {
  scope: RequestScope;
  catalog: Catalog;
  handoffs?: import("../vault/handoff.js").Handoff[];
  items: Candidate[];
  conditions: unknown[];
  limit: number;
  cursor?: string;
  now: number;
}
// The signature binds position to scope, ordered results, periods and query.
// Pagination never relies on the last list sent to this stdio connection.
export function page({ scope, catalog, items, conditions, limit, cursor, now, handoffs }: Page) {
  const identity = hash(
    JSON.stringify([
      scope.binding.key,
      scope.actor,
      conditions,
      catalog.skipped,
      handoffs,
      items.map((c) => [
        c.note.id,
        c.note.path,
        c.note.revision,
        current(c.note, now),
        c.note.freshness,
        c.note.assessment?.warnings,
        c.conflicts,
      ]),
    ]),
  );
  const at = (offset: number) => "p_" + offset + "_" + hash(identity + " " + offset).slice(0, 24);
  let start = 0;
  if (cursor !== undefined) {
    start = Number(cursor.split("_")[1]);
    if (!Number.isSafeInteger(start) || start <= 0 || start >= items.length || cursor !== at(start))
      throw new Fault("changed", "一覧または条件が変わりました。先頭から再取得してください。");
  }
  const rows = items.slice(start, start + limit).map((c) => brief(c, now));
  const skipped = Object.values(catalog.skipped).some(Boolean) ? catalog.skipped : undefined;
  function take(count: number) {
    const remaining = items.length - start - count;
    return {
      status: remaining ? "partial" : items.length || handoffs?.length ? "ok" : "no_match",
      context: scope.context,
      handoffs: !start && handoffs?.length ? handoffs : undefined,
      items: rows.slice(0, count),
      remaining,
      cursor: remaining ? at(start + count) : undefined,
      skipped,
    };
  }
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(JSON.stringify(take(mid))) <= LIST_BYTES) low = mid;
    else high = mid - 1;
  }
  if (rows.length && !low) throw new Fault("too_large", "一覧の項目が上限を超えています。");
  return take(low);
}
