import { HOOK_BYTES } from "../core/protocol.js";
import { cautions, isStale, top, type Candidate } from "../core/select.js";
import { digest, hash, line } from "../core/text.js";
import type { Note } from "../vault/markdown.js";
import type { Delivery, Session } from "../state/session.js";
import { wrap, type HookEvent } from "../clients/inputs.js";

function display(s: string) {
  return line(s).replace(/[:()/[\]]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
}
function action(n: Note) {
  if (
    n.freshness !== "fresh" ||
    n.attributes.memory_verified_body !== digest(n.body) ||
    n.status !== "active"
  )
    return;
  const h = n.heads.filter((x) => x.level === 2 && x.title === "次の一手");
  if (h.length !== 1) return;
  const text = n.body.slice(h[0].content, h[0].end).trim();
  if (
    !text ||
    line(text) !== text ||
    Buffer.byteLength(text) > 144 ||
    /[`*_[\]<>]|^[-+#>]/.test(text)
  )
    return;
  return text;
}
interface Row {
  id: string;
  rank: number;
  code: string;
  stale: boolean;
  candidate?: Candidate;
  stamp?: Delivery;
  variants: string[];
}
function variant(n: Note, title: string, level: number) {
  const alias = level === 2 && n.aliases[0] ? display(n.aliases[0]) : "";
  const topic = level >= 1 && n.topic ? display(n.topic) : "";
  const extra = [topic, alias].filter(Boolean).join("/");
  return n.id + ":" + title + (extra ? "(" + extra + ")" : "");
}
function makeRow(
  c: Candidate,
  old: Session,
  picks: Set<string>,
  changed: boolean,
  newQuery: boolean,
): Row | undefined {
  const n = c.note,
    prev = old.sent[n.id],
    seen = old.read[n.id];
  const warnings = cautions(c);
  const warning = warnings.join("") + c.conflicts.join(",") + "|" + (n.freshness ?? "unchecked");
  const pin = n.pin,
    highlight = picks.has(n.id);
  const detail = pin || highlight || warnings.length > 0;
  const updated = (prev && prev.revision !== n.revision) || (seen && seen !== n.revision);
  const transition = prev && prev.warning !== warning;
  if (!updated && !transition) {
    if (prev && (!detail || prev.detail)) return;
    if (!prev && !changed && (!c.order || !newQuery)) return;
  }
  const title = display(n.title);
  const prefix =
    (updated ? "[UPDATED] " : "") +
    (transition && !warnings.length
      ? n.freshness === null && n.sources.length
        ? "[UNCHECKED] "
        : "[RESOLVED] "
      : "") +
    (pin ? "[PIN] " : "") +
    (highlight ? "[TOP] " : "") +
    warnings.join("");
  const expanded = line(
    prefix +
      " " +
      n.id +
      " " +
      title +
      "｜" +
      (warnings.length ? "原文を確認" : (action(n) ?? "原文を確認")),
  );
  const brief = line(prefix + " " + n.id + " " + title);
  const rank = warnings.length ? 0 : updated || transition ? 1 : pin ? 2 : highlight ? 3 : 4;
  return {
    id: n.id,
    rank,
    candidate: c,
    stale: isStale(n),
    code: warnings.join(""),
    stamp: { revision: n.revision, warning, detail },
    variants:
      detail || updated || transition
        ? [expanded, expanded, brief]
        : [2, 1, 0].map((x) => variant(n, title, x)),
  };
}
function fit(
  rows: Row[],
  left: number,
  omittedStale: number,
  first: string,
  e: HookEvent,
  level: number,
) {
  const content = [first],
    posted: Row[] = [];
  let warnings = 0,
    stale = omittedStale,
    rest = left;
  const over = () => Buffer.byteLength(wrap(e, content.join("\n"))) > HOOK_BYTES;
  // A complete JSON envelope, including escaped separators and the count
  // lines, must fit. Never truncate an identifier or half of an instruction.
  function count(row: Row) {
    if (row.stale) stale++;
    else if (row.code) warnings++;
    else rest++;
  }
  let cost = Buffer.byteLength(wrap(e, first));
  for (const row of rows) {
    const text = row.variants[level];
    const extra = Buffer.byteLength(JSON.stringify(text)); // remove quotes, add escaped LF
    if (cost + extra > HOOK_BYTES) {
      count(row);
      continue;
    }
    content.push(text);
    posted.push(row);
    cost += extra;
  }
  for (;;) {
    content.length = posted.length + 1;
    if (stale) content.push("他" + stale + "件は memory-meditate で一括確認。");
    if (warnings) content.push("その他の注意 " + warnings + "件。原文を確認。");
    content.push("残り" + rest + "件" + (rest ? " → memory_recall" : ""));
    if (!over()) break;
    if (!posted.length) throw Error("Hook header too large");
    count(posted.pop()!);
  }
  return { out: wrap(e, content.join("\n")), posted };
}

// Only break ties when the complete catalog will not fit. Keep the first
// occurrence of each kind ahead of its second, within a score and scope.
function rotateTies(rows: Row[]) {
  const count = new Map<string, number>();
  let last = "",
    groupIndex = 0;
  return rows
    .map((row, i) => {
      const c = row.candidate;
      const group =
        c && row.rank === 4
          ? [c.order, c.matches.length, c.titleHits, c.headingHits, c.note.scope].join("/")
          : String(i);
      if (group !== last) {
        count.clear();
        last = group;
        groupIndex++;
      }
      const key = c?.note.kind ?? "plain",
        turn = count.get(key) ?? 0;
      count.set(key, turn + 1);
      return { row, turn, groupIndex };
    })
    .sort((a, b) => a.groupIndex - b.groupIndex || a.turn - b.turn)
    .map((x) => x.row);
}

export function formatHook(
  event: HookEvent,
  project: string,
  state: Session,
  items: Candidate[],
  repeatContext = false,
  skipped = 0,
  transfer?: import("../vault/handoff.js").Handoff,
) {
  const first = !state.catalog;
  const newQuery = state.task !== hash(event.prompt);
  const catalog = hash(
    skipped +
      "|" +
      items
        .map((c) => [c.note.id, c.note.revision, c.note.freshness, c.conflicts.join(",")].join(":"))
        .sort()
        .join("\n"),
  );
  const changed = state.catalog !== catalog;
  const name = project + " " + state.context + " [REF]";
  const unchecked = items.filter((c) => c.note.sources.length && c.note.freshness === null).length;
  const preview = transfer ? hash(JSON.stringify(transfer)) : undefined;
  const handoff = preview !== state.preview;
  state.preview = preview;
  const header =
    name +
    (first
      ? " 記憶は参考情報。適用前に memory_read で原文を確認。成功時も依頼と結果を照合。"
      : "") +
    (handoff
      ? transfer
        ? "\n[HANDOFF] " + display(transfer.next) + " → memory_recall"
        : "\n以前の引き継ぎは対象外。"
      : "") +
    (first && !items.length && !skipped && !transfer ? "\n案件の記憶0件。" : "") +
    (skipped ? "\n読取保留 " + skipped + "件。" : "") +
    (unchecked ? "\n根拠未照合 " + unchecked + "件。" : "");
  const picks = top(items);
  const rows: Row[] = [];
  const current = new Set<string>();
  let left = 0,
    stale = 0;
  for (const c of items) {
    const id = c.note.id;
    current.add(id);
    const row = makeRow(c, state, picks, changed, newQuery);
    if (row) rows.push(row);
    else if (!state.sent[id] && !cautions(c).length) left++;
  }
  for (const id of new Set([...Object.keys(state.sent), ...Object.keys(state.read)])) {
    if (!current.has(id)) {
      const text = "[REMOVED] " + id + " は対象外。以前の判断を使わない。";
      rows.push({ id, rank: 0, code: "removed", stale: false, variants: [text, text, text] });
    }
  }
  state.catalog = catalog;
  if (!first && !rows.length && !changed && !handoff)
    return repeatContext ? wrap(event, name + " 必要な原文は memory_recall で確認。") : "";
  // Stable sort keeps relevance order within each class.
  rows.sort((a, b) => a.rank - b.rank);
  const fitting = rows.filter((r) => !r.stale || ++stale <= 3);
  let result = fit(fitting, left, Math.max(stale - 3, 0), header, event, 0);
  for (let i = 1; i < 3 && result.posted.length < fitting.length; i++) {
    result = fit(fitting, left, Math.max(stale - 3, 0), header, event, i);
  }
  if (result.posted.length < fitting.length) {
    result = fit(rotateTies(fitting), left, Math.max(stale - 3, 0), header, event, 2);
  }
  for (const row of result.posted) {
    if (row.stamp) {
      state.sent[row.id] = row.stamp;
      if (state.read[row.id]) state.read[row.id] = row.stamp.revision;
    } else {
      delete state.sent[row.id];
      delete state.read[row.id];
    }
  }
  return result.out;
}
