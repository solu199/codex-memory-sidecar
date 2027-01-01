import { ensure } from "../core/protocol.js";
export type Patch = { from: number; to: number; insert: string };
export const newline = (s: string) => s.match(/\r?\n/)?.[0] ?? "\n";

// All offsets are in the original source. Stable sort preserves the caller's
// order for several new sections at EOF. Reject overlapping replacements.
export function spliceText(original: string, edits: Patch[]) {
  let cursor = 0,
    out = "";
  for (const { from, to, insert } of edits.sort((a, b) => a.from - b.from || a.to - b.to)) {
    ensure(cursor <= from && from <= to && to <= original.length, "編集範囲が重なっています。");
    out += original.slice(cursor, from) + insert;
    cursor = to;
  }
  return out + original.slice(cursor);
}
