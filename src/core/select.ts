import { cmp, normalize } from "./text.js";
import type { Note } from "../vault/markdown.js";
import { current } from "../vault/scan.js";

export interface Candidate {
  note: Note;
  conflicts: string[];
  matches: string[];
  reason: "id" | "path" | "title" | "reference" | "terms" | "catalog";
  order: number;
  titleHits: number;
  headingHits: number;
}
export interface Query {
  task?: string;
  paths?: string[];
  follow?: boolean;
}
export function terms(input: string) {
  const result = new Set<string>();
  for (const token of normalize(input).match(
    /[a-z0-9]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu,
  ) ?? []) {
    if (/^[a-z0-9]/.test(token)) result.add(token);
    else {
      const letters = Array.from(token);
      for (let i = 1; i < letters.length; i++) result.add(letters[i - 1] + letters[i]);
    }
  }
  return result;
}
function includesExact(text: string, value: string) {
  if (!value) return false;
  const latin = /[a-z0-9]/;
  if (!latin.test(value) && Array.from(value).length < 2) return false;
  for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + 1)) {
    if (latin.test(value[0]) && i > 0 && latin.test(text[i - 1])) continue;
    if (latin.test(value.at(-1)!) && latin.test(text[i + value.length] ?? "")) continue;
    return true;
  }
  return false;
}

export function collisions(notes: Note[]) {
  const groups = new Map<string, string[]>();
  const result = new Map<string, Set<string>>();
  for (const n of notes) {
    const add = (key: string) => {
      const k = n.scope + "\0" + key;
      const group = groups.get(k);
      if (group) group.push(n.id);
      else groups.set(k, [n.id]);
    };
    if (n.topic) add("topic:" + n.topic);
    if (n.named && normalize(n.title)) add("title:" + normalize(n.title));
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const id of group) {
      const peers = result.get(id) ?? new Set<string>();
      for (const other of group) if (other !== id) peers.add(other);
      result.set(id, peers);
    }
  }
  return result;
}

function codeSource(source: string) {
  const path = source.split("#", 1)[0];
  return path.includes(":") ? undefined : path;
}
function mentioned(review: string | undefined, target: string) {
  if (!review) return false;
  return review.split(/[\s、。()（）「」,;`<>"'|]+/u).includes(target);
}
function byPath(n: Note, paths: string[]) {
  return paths.filter(
    (p) => n.sources.some((source) => codeSource(source) === p) || mentioned(n.review, p),
  );
}
export function oneHop(n: Note, other: Note) {
  return (
    n.scope === other.scope &&
    n.id !== other.id &&
    other.id.startsWith("n_") &&
    (n.sources.includes("note:" + other.id) ||
      mentioned(n.review, "note:" + other.id) ||
      mentioned(n.review, other.id))
  );
}
export function isStale(n: Note) {
  return n.freshness === "stale_missing" || n.freshness === "stale_modified";
}
export function cautions(c: Candidate) {
  const list: string[] = [];
  const inherited = c.note.assessment?.warnings ?? [];
  if (c.conflicts.length || inherited.includes("[CONFLICT]")) list.push("[CONFLICT]");
  if (c.note.status === "review" || inherited.includes("[REVIEW]")) list.push("[REVIEW]");
  if (isStale(c.note)) list.push("[STALE]");
  return list;
}
function compare(a: Candidate, b: Candidate) {
  return (
    b.order - a.order ||
    b.matches.length - a.matches.length ||
    b.titleHits - a.titleHits ||
    b.headingHits - a.headingHits ||
    Number(a.note.scope === "Shared") - Number(b.note.scope === "Shared") ||
    cmp(a.note.id, b.note.id)
  );
}

export function select(
  notes: Note[],
  now: number,
  query: Query = {},
  inventory = false,
): Candidate[] {
  const active = notes.filter((n) => current(n, now));
  const conflicts = collisions(active);
  const paths = query.paths ?? [];
  const task = query.task?.trim() ?? "";
  const norm = normalize(task);
  const words = terms(task);
  const literalPaths = new Set(
    task.split(/[\s、。()（）「」,;`<>"'|]+/u).filter((p) => p.includes("/") || p.includes(".")),
  );
  const sourcePaths = [...new Set([...paths, ...literalPaths])];
  const directIds = new Set(
    task.match(/(?<![a-zA-Z0-9_])(?:n_[a-z0-9]{8}|tmp_[a-f0-9]{8})(?![a-zA-Z0-9_])/g) ?? [],
  );
  const ranked: Candidate[] = [];
  const direct: Note[] = [];
  for (const note of inventory ? notes : active) {
    const c: Candidate = {
      note,
      conflicts: [...(conflicts.get(note.id) ?? [])].sort(),
      matches: [],
      reason: "catalog",
      order: 0,
      titleHits: 0,
      headingHits: 0,
    };
    const hits = byPath(note, sourcePaths);
    if (directIds.has(note.id)) {
      c.order = 4;
      c.reason = "id";
      c.matches = [note.id];
    } else if (hits.length) {
      c.order = 4;
      c.reason = "path";
      c.matches = hits;
    } else if (task) {
      const names = [note.title, ...note.aliases, ...(note.topic ? [note.topic] : [])];
      const match = names.filter((s) => includesExact(norm, normalize(s)));
      if (match.length) {
        c.order = 3;
        c.reason = "title";
        c.matches = match;
      } else if (words.size) {
        const title = terms([...names, ...note.tags].join(" "));
        const section = terms(note.heads.map((h) => h.title).join(" "));
        const body = terms(note.body);
        for (const word of words) {
          if (title.has(word)) c.titleHits++;
          if (section.has(word)) c.headingHits++;
          if (title.has(word) || section.has(word) || body.has(word)) c.matches.push(word);
        }
        if (c.matches.length) {
          c.order = 1;
          c.reason = "terms";
        }
      }
    }
    if (c.order >= 3) direct.push(note);
    ranked.push(c);
  }
  // Take a snapshot of the direct hits. A reverse hit never seeds another hop.
  if (query.follow !== false)
    for (const c of ranked) {
      if (c.order >= 3) continue;
      const sources = direct.filter((n) => oneHop(c.note, n));
      if (sources.length) {
        c.order = 2;
        c.reason = "reference";
        c.matches = sources.map((n) => n.id);
      }
    }
  if (inventory) return ranked.sort((a, b) => cmp(a.note.id, b.note.id));
  return ranked.filter((c) => !paths.length || c.order > 0).sort(compare);
}

export function top(candidates: Candidate[]) {
  const topics = new Set<string>(),
    picked = new Set<string>();
  for (const c of candidates) {
    const n = c.note,
      key = n.topic || n.id;
    if (!c.order || n.pin || cautions(c).length || topics.has(key)) continue;
    topics.add(key);
    picked.add(n.id);
    if (picked.size === 2) break;
  }
  return picked;
}
