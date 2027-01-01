import { isDeepStrictEqual } from "node:util";
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type Node,
  type YAMLSeq,
} from "yaml";
import { ensure } from "../core/protocol.js";
import { parseNote, splitMarkdown, type Note } from "./markdown.js";
import { newline, spliceText, type Patch } from "./patch.js";

type Meta = Record<string, unknown>;
type Span = { from: number; to: number; value: string };
const unsafe = "安全な編集範囲を特定できない YAML です。";
const lineStart = (src: string, pos: number) => src.lastIndexOf("\n", pos - 1) + 1;
function lineEnd(src: string, pos: number) {
  const idx = src.indexOf("\n", pos);
  return idx < 0 ? src.length : idx + 1;
}
function encode(value: unknown, style?: string): string {
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return "[" + value.map((x) => encode(x)).join(", ") + "]";
  ensure(typeof value === "string" && !/[\r\n\0]/.test(value), unsafe);
  if (style === "QUOTE_SINGLE") return "'" + value.replaceAll("'", "''") + "'";
  if (
    style !== "QUOTE_DOUBLE" &&
    /^[\p{L}_][\p{L}\p{N}_./@-]*$/u.test(value) &&
    !/^(?:null|true|false)$/i.test(value)
  )
    return value;
  return JSON.stringify(value);
}
function range(node: unknown) {
  ensure(isScalar(node) || isSeq(node) || isMap(node), unsafe);
  ensure(node.range, unsafe);
  return node.range;
}
function scalarItem(item: unknown): Span {
  ensure(isScalar(item) && typeof item.value === "string", unsafe);
  const [from, to] = range(item);
  return { from, to, value: item.value };
}
function sequencePatches(
  src: string,
  seq: YAMLSeq,
  next: string[],
  eol: string,
  removeKey = false,
): Patch[] {
  const [from, to] = range(seq);
  const old = seq.items.map(scalarItem);
  const byValue = new Map(old.map((item) => [item.value, item]));
  const raw = (v: string) => {
    const item = byValue.get(v);
    return item ? src.slice(item.from, item.to) : encode(v);
  };
  if (seq.flow) {
    const first = old[0]?.from ?? from + 1,
      last = old.at(-1)?.to ?? to - 1;
    const prefix = src.slice(from, first),
      suffix = src.slice(last, to);
    const gaps = old.slice(1).map((item, i) => src.slice(old[i].to, item.from));
    ensure(
      /^\[\s*$/.test(prefix) &&
        /^\s*,?\s*\]$/.test(suffix) &&
        gaps.every((g) => /^\s*,\s*$/.test(g)),
      unsafe,
    );
    const items = next
      .map((v, i) => (i ? (gaps[i - 1] ?? gaps.at(-1) ?? ", ") : "") + raw(v))
      .join("");
    return [
      { from, to, insert: prefix + items + (next.length ? suffix : suffix.replace(",", "")) },
    ];
  }
  ensure(old.length, unsafe);
  const rows = old.map((item) => {
    const start = lineStart(src, item.from),
      end = lineEnd(src, item.to);
    const lead = src.slice(start, item.from),
      tail = src.slice(item.to, end);
    ensure(
      /^ *- +$/.test(lead) &&
        !/[\n\r]/.test(src.slice(item.from, item.to)) &&
        /^[ \t]*(?:#[^\r\n]*)?(?:\r?\n)?$/.test(tail),
      unsafe,
    );
    return { ...item, start, end, lead, tail };
  });
  const remaining = rows.filter((r) => next.includes(r.value)).map((r) => r.value);
  const simple =
    remaining.every((v, i) => v === next[i]) && new Set(remaining).size === remaining.length;
  const changes: Patch[] = [];
  if (simple) {
    for (const [i, r] of rows.entries()) {
      if (next.includes(r.value)) continue;
      const comment = r.tail.includes("#") ? r.lead.split("-")[0] + r.tail.trimStart() : "";
      const empty =
        !removeKey && !next.length && i === 0 ? r.lead.split("-")[0] + "  []" + eol : "";
      changes.push({ from: r.start, to: r.end, insert: empty + comment });
    }
    const at = rows.at(-1)!.end;
    const extra = next.slice(remaining.length);
    if (extra.length)
      changes.push({
        from: at,
        to: at,
        insert:
          (src[at - 1] === "\n" ? "" : eol) +
          extra.map((v) => rows[0].lead + raw(v) + eol).join(""),
      });
  } else {
    // A full ordered sources replacement may also reorder items. Never guess
    // which item a comment belongs to when reordering.
    ensure(
      rows.every((r, i) => !r.tail.includes("#") && (!i || r.start === rows[i - 1].end)),
      unsafe,
    );
    changes.push({
      from: rows[0].start,
      to: rows.at(-1)!.end,
      insert: next.map((v) => rows[0].lead + raw(v) + eol).join(""),
    });
  }
  return changes;
}
function parse(src: string) {
  const doc = parseDocument(src, {
    keepSourceTokens: true,
    uniqueKeys: true,
    schema: "core",
    prettyErrors: false,
  });
  ensure(!doc.errors.length && !doc.warnings.length, unsafe);
  visit(doc, (_, node) => {
    ensure(
      !isAlias(node) && !(node && typeof node === "object" && "anchor" in node && node.anchor),
      "共有アンカーのある YAML は手作業で確認してください。",
    );
  });
  ensure(doc.contents === null || isMap(doc.contents), unsafe);
  return doc.contents;
}

export function patchFront(src: string, before: Meta, after: Meta, eol: string) {
  const map = parse(src);
  const pending = new Set(Object.keys(after));
  const changes: Patch[] = [];
  const flow = !!map?.flow;
  const spans: Span[] = [];
  let indent = "";
  for (const pair of map?.items ?? []) {
    const key = scalarItem(pair.key),
      k = key.value;
    const value = pair.value as Node;
    const [from, to, end] = range(value);
    pending.delete(k);
    spans.push({ ...key, to });
    if (!flow) {
      indent = src.slice(lineStart(src, key.from), key.from);
      ensure(/^ *$/.test(indent), unsafe);
    }
    if (!Object.hasOwn(after, k)) {
      if (!flow) {
        const begin = lineStart(src, key.from);
        if (isSeq(value) && !value.flow) {
          // A change to an external-only source drops old local verification
          // values. Keep comments on the key, items and intervening lines.
          ensure(k === "memory_verified_blobs" || k === "memory_review", unsafe);
          const comments = sequencePatches(src, value, [], eol, true);
          const keyEnd = lineEnd(src, key.to);
          const header = src.slice(key.to, keyEnd);
          const mark = header.indexOf("#");
          changes.push(
            { from: begin, to: keyEnd, insert: mark < 0 ? "" : indent + header.slice(mark) },
            ...comments,
          );
        } else {
          ensure(isScalar(value) || (isSeq(value) && value.flow), unsafe);
          const block =
            isScalar(value) && (value.type === "BLOCK_LITERAL" || value.type === "BLOCK_FOLDED");
          ensure(block || !src.slice(key.from, to).includes("\n"), unsafe);
          const tail = block ? src.slice(key.to, lineEnd(src, key.to)) : src.slice(to, end);
          const mark = tail.indexOf("#");
          changes.push({
            from: begin,
            to: from === end ? lineEnd(src, from) : end,
            insert: mark < 0 ? "" : indent + tail.slice(mark),
          });
        }
      }
      continue;
    }
    if (isDeepStrictEqual(before[k], after[k])) continue;
    if (isSeq(value) && Array.isArray(after[k])) {
      changes.push(...sequencePatches(src, value, after[k] as string[], eol));
    } else {
      ensure(isScalar(value) && !src.slice(from, to).includes("\n"), unsafe);
      const insert = encode(after[k], value.type);
      changes.push({
        from,
        to,
        insert: from === to ? " " + insert + (src[to] === "#" ? " " : "") : insert,
      });
    }
  }
  if (flow && map) {
    const [start, end] = range(map);
    // For a compact mapping, remove only the omitted pairs and delimiters.
    // Preserve each unaffected pair, its quoting and internal whitespace.
    const kept: string[] = [];
    let last = start + 1;
    for (const span of spans) {
      ensure(/^\s*,?\s*$/.test(src.slice(last, span.from)), unsafe);
      last = span.to;
      if (!Object.hasOwn(after, span.value)) continue;
      kept.push(
        spliceText(
          src.slice(span.from, span.to),
          changes
            .filter((c) => c.from >= span.from && c.to <= span.to)
            .map((c) => ({ ...c, from: c.from - span.from, to: c.to - span.from })),
        ),
      );
    }
    ensure(/^\s*,?\s*$/.test(src.slice(last, end - 1)), unsafe);
    const extra = [...pending].map((k) => JSON.stringify(k) + ": " + encode(after[k]));
    if (spans.length === kept.length) {
      if (extra.length)
        changes.push({
          from: last,
          to: last,
          insert: (kept.length ? ", " : "") + extra.join(", "),
        });
    } else {
      return src.slice(0, start + 1) + [...kept, ...extra].join(", ") + src.slice(end - 1);
    }
  } else if (pending.size) {
    const text = [...pending].map((k) => indent + k + ": " + encode(after[k]) + eol).join("");
    changes.push({ from: src.length, to: src.length, insert: text });
  }
  return spliceText(src, changes);
}

// Preserve the original BOM, delimiters, unowned fields and body bytes. An
// independent parse of the result must agree on every property before a write.
export async function rewrite(n: Note, attrs: Meta, body = n.body) {
  const eol = newline(n.text),
    parts = splitMarkdown(n.text)!;
  let text: string;
  if (parts.front === undefined) {
    const prefix = n.text.startsWith("\uFEFF") ? "\uFEFF" : "";
    text = prefix + "---" + eol + patchFront("", {}, attrs, eol) + "---" + eol + body;
  } else {
    const start = n.text.indexOf("\n") + 1;
    const suffix = n.text.slice(start + parts.front.length, n.text.length - n.body.length);
    text =
      n.text.slice(0, start) + patchFront(parts.front, n.attributes, attrs, eol) + suffix + body;
  }
  const output = splitMarkdown(text);
  ensure(output?.front !== undefined, unsafe);
  parse(output.front);
  const updated = await parseNote(n.scope, n.path, text);
  ensure(
    typeof updated !== "string" &&
      updated.body === body &&
      isDeepStrictEqual(updated.attributes, attrs),
    "編集後の本文または属性が意図した結果と一致しません。",
  );
  return updated;
}
