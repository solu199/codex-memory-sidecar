import { digest } from "../core/text.js";
import { splitMarkdown, type Note } from "./markdown.js";

// Reuse the read parser's structural events. Only top-level collection pairs
// have a removable range. An ambiguous representation falls back to full text.
export async function caseVersion(n: Note) {
  if (n.attributes.aliases === undefined && n.attributes.tags === undefined) return n.revision;
  const parts = splitMarkdown(n.text);
  if (!parts?.front) return n.revision;
  const src = parts.front;
  const Y = await import("js-yaml"),
    T = Y.EVENT_ID;
  const events = Y.parseEvents(src, { maxDepth: 24 });
  const root = events[1];
  if (root?.type !== T.MAPPING) return n.revision;
  const flow = root.style === Y.COLLECTION_STYLE.FLOW;
  const spans: [number, number][] = [];
  for (let i = 2; i < events.length; ) {
    const k = events[i++];
    if (k.type === T.POP) break;
    if (k.type !== T.SCALAR) return n.revision;
    const key = Y.getScalarValue(src, k);
    const value = events[i++];
    if (value.type !== T.SEQUENCE && value.type !== T.MAPPING) continue;
    let depth = 1,
      last = value.start;
    while (i < events.length && depth) {
      const e = events[i++];
      if (e.type === T.POP) depth--;
      else if (e.type === T.SEQUENCE || e.type === T.MAPPING) depth++;
      else if (e.type === T.SCALAR) last = e.valueEnd;
    }
    if (key !== "aliases" && key !== "tags") continue;
    if (value.type !== T.SEQUENCE || depth) return n.revision;
    const start = flow
      ? k.valueStart - Number(k.style !== Y.SCALAR_STYLE.PLAIN)
      : src.lastIndexOf("\n", k.valueStart - 1) + 1;
    if (flow) {
      if (value.style !== Y.COLLECTION_STYLE.FLOW || !/[{,]\s*$/.test(src.slice(0, start)))
        return n.revision;
    } else if (!/^[ \t]*["']?$/.test(src.slice(start, k.valueStart))) return n.revision;
    if (value.style === Y.COLLECTION_STYLE.FLOW) {
      const rest = src.slice(last === value.start ? last + 1 : last);
      const end = /^["']?[\s,]*(?:(?:#[^\n]*\n)[\s,]*)*\]/.exec(rest);
      if (!end) return n.revision;
      last = src.length - rest.length + end[0].length;
    }
    if (flow) {
      spans.push([start, last]);
      continue;
    }
    const nl = src.indexOf("\n", last);
    spans.push([start, nl < 0 ? src.length : nl + 1]);
  }
  let comparison = src;
  for (const [a, b] of spans.reverse()) {
    const before = comparison.slice(0, a),
      after = comparison.slice(b);
    if (!flow) comparison = before + after;
    else if (/^\s*,/.test(after)) comparison = before + after.replace(/^\s*,\s*/, "");
    else if (/^\s*}/.test(after)) comparison = before.replace(/,\s*$/, "") + after;
    else return n.revision;
  }
  const offset = n.text.indexOf("\n") + 1;
  return "rev_" + digest(n.text.slice(0, offset) + comparison + n.text.slice(offset + src.length));
}
