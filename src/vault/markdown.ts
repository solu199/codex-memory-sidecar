import { basename, extname } from "node:path";
import { kinds, record, type Kind } from "../core/protocol.js";
import { clip, digest, hash, line } from "../core/text.js";
import { containsLikelySecret } from "../secret-detection.js";

export interface Heading {
  title: string;
  level: number;
  start: number;
  end: number;
  content: number;
}

// Read only the ATX boundaries needed by titles and section reads. Offsets
// refer to the original string, including CRLF, not the comparison copy.
export function headings(body: string): Heading[] {
  const found: Heading[] = [];
  const stack: Heading[] = [];
  let fence = "",
    width = 0,
    pos = 0;
  while (pos < body.length) {
    const lf = body.indexOf("\n", pos);
    const stop = lf < 0 ? body.length : lf + 1;
    const row = body.slice(pos, lf < 0 ? body.length : lf).replace(/\r$/, "");
    const start = pos;
    pos = stop;
    const edge = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(row);
    if (fence) {
      if (edge && edge[1][0] === fence && edge[1].length >= width && !edge[2].trim()) fence = "";
      continue;
    }
    if (edge && !(edge[1][0] === "`" && edge[2].includes("`"))) {
      fence = edge[1][0];
      width = edge[1].length;
      continue;
    }
    const hit = /^ {0,3}(#{1,6})(?=$|[\t ])(.*)$/.exec(row);
    if (!hit) continue;
    const level = hit[1].length;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()!.end = start;
    const h = {
      title: hit[2].replace(/[ \t]+#+[ \t]*$/, "").trim(),
      level,
      start,
      content: stop,
      end: body.length,
    };
    found.push(h);
    stack.push(h);
  }
  return found;
}
export function section(body: string, heads: Heading[], name: string) {
  const hits = heads.filter((h) => h.title === name);
  if (hits.length !== 1) return;
  return body.slice(hits[0].start, hits[0].end);
}
export function splitMarkdown(text: string) {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const first = /^---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!first) return { body: source, front: undefined };
  const rest = source.slice(first[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return;
  return {
    body: rest.slice(closing.index + closing[0].length),
    front: rest.slice(0, closing.index),
  };
}

type YamlReader = typeof import("js-yaml");
let reader: YamlReader | undefined;
export async function properties(
  front: string | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (!front || front.split(/\r?\n/).every((row) => !row.trim() || row.trimStart().startsWith("#")))
    return {};
  // Only a note with properties needs a YAML loader. No AST, MD parser,
  // server protocol or settings writer is in the list-reading path.
  reader ??= await import("js-yaml");
  try {
    const data = reader.load(front, { schema: reader.CORE_SCHEMA, maxAliases: 0, maxDepth: 24 });
    return record(data) ? data : undefined;
  } catch {
    return;
  }
}
const scalar = (x: unknown): x is string =>
  typeof x === "string" && !!x.trim() && !/[\r\n\0]/.test(x);
function stringArray(x: unknown): x is string[] {
  return Array.isArray(x) && x.every(scalar);
}
export function instant(x: unknown, def: number) {
  if (x === undefined) return def;
  if (!scalar(x) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(x))
    return NaN;
  const date = x.slice(0, 10);
  const midnight = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date)
    return NaN;
  return Date.parse(x);
}
export function temporaryId(scope: string, path: string) {
  return "tmp_" + hash(scope + "\0" + path).slice(0, 8);
}
const unnamed = /^(?:無題|untitled)(?:[ _-]?\d+| \(\d+\))?$/iu;
function provisional(body: string) {
  const first = body.split(/\r?\n/).find((x) => x.trim());
  if (!first || /^(?: {4}|\t)/.test(first)) return;
  const text = first.trim();
  if (
    !/^[\p{L}\p{N}「『“(（]/u.test(text) ||
    /^(?:\d+[.)]\s|https?:\/\/)/i.test(text) ||
    /[`{}]|(?:\b(?:const|let|var|import|function|export|return|class|def)\s)|^[\w.$-]+\s*[=(:]/u.test(
      text,
    ) ||
    containsLikelySecret(text)
  )
    return;
  return "〔仮題〕" + clip(line(text), 48);
}
export interface Note {
  assessment?: import("../core/freshness.js").Assessment;
  scope: string;
  path: string;
  id: string;
  title: string;
  tentative: boolean;
  named: boolean;
  kind: Kind | null;
  topic?: string;
  review?: string;
  status: "active" | "review";
  pin: boolean;
  aliases: string[];
  tags: string[];
  sources: string[];
  body: string;
  heads: Heading[];
  revision: string;
  attributes: Record<string, unknown>;
  text: string;
  from: number;
  until: number;
  freshness: null | "fresh" | "stale_modified" | "stale_missing";
}
export type ParseResult = Note | "excluded" | "invalid" | "sensitive";

export async function parseNote(scope: string, path: string, text: string): Promise<ParseResult> {
  if (containsLikelySecret(path) || containsLikelySecret(text)) return "sensitive";
  const parts = splitMarkdown(text);
  if (!parts || text.includes("\0")) return "invalid";
  const { body, front } = parts;
  const meta = front === undefined ? {} : await properties(front);
  if (!meta) return "invalid";
  const status = meta.memory_status === undefined ? "active" : meta.memory_status;
  if (status === "draft" || status === "retired" || status === "superseded" || !body.trim())
    return "excluded";
  const kind = meta.memory_kind;
  const id = meta.memory_id;
  const topic = meta.memory_topic;
  // Obsidian users may clear the status before removing its old explanation.
  const reason = status === "review" ? meta.memory_review : undefined;
  const review =
    reason === null || (typeof reason === "string" && !reason.trim()) ? undefined : reason;
  const aliases = meta.aliases === undefined ? [] : meta.aliases;
  const sources = meta.memory_sources === undefined ? [] : meta.memory_sources;
  const tags = meta.tags === undefined ? [] : meta.tags;
  const from = instant(meta.memory_from, -Infinity);
  const until = instant(meta.memory_until, Infinity);
  if (
    (status !== "active" && status !== "review") ||
    (id !== undefined && (!scalar(id) || !/^n_[a-z0-9]{8}$/.test(id))) ||
    (kind !== undefined && !kinds.some((k) => k === kind)) ||
    (meta.memory_pin !== undefined && typeof meta.memory_pin !== "boolean") ||
    (topic !== undefined && !scalar(topic)) ||
    (review !== undefined && !scalar(review)) ||
    !stringArray(aliases) ||
    !stringArray(tags) ||
    !stringArray(sources) ||
    (meta.memory_verified_blobs !== undefined && !stringArray(meta.memory_verified_blobs)) ||
    (meta.memory_verified_at !== undefined &&
      !Number.isFinite(instant(meta.memory_verified_at, NaN))) ||
    (meta.memory_verified_body !== undefined &&
      (!scalar(meta.memory_verified_body) || !/^[0-9a-f]{12}$/.test(meta.memory_verified_body))) ||
    !(from < until)
  )
    return "invalid";
  const heads = headings(body);
  const h1 = heads.find((h) => h.level === 1)?.title;
  const base = basename(path, extname(path));
  const unnamedPath = !h1 && unnamed.test(base);
  const hint = unnamedPath ? provisional(body) : undefined;
  const title = line(h1 || hint || base);
  return {
    scope,
    path,
    title,
    tentative: !!hint,
    named: !unnamedPath && !unnamed.test(title),
    kind: (kind as Kind | undefined) ?? null,
    topic,
    review,
    status,
    pin: meta.memory_pin === true,
    aliases,
    tags,
    sources,
    id: id ?? temporaryId(scope, path),
    revision: "rev_" + digest(text),
    body,
    heads,
    attributes: meta,
    text,
    from,
    until,
    freshness: null,
  };
}
