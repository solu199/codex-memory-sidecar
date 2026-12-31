import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Binding } from "../scope/binding.js";
import { catalogFor } from "../core/freshness.js";
import { sourceStamp, SourceFiles } from "../core/sources.js";
import { hash } from "../core/text.js";
import { relativeSource } from "../scope/path.js";
import { readOptional, writeJson } from "../state/files.js";
import { readable } from "../state/pending.js";
import { headings, parseNote, type Note } from "../vault/markdown.js";
import { scopeNames, vaultStamp } from "../vault/scan.js";

// Only the short-lived Hook uses this projection. MCP, verification, edits
// and doctor always load the originals. Never cache bodies or code content.
function project(n: Note) {
  return {
    scope: n.scope,
    path: n.path,
    id: n.id,
    title: n.title,
    tentative: n.tentative,
    named: n.named,
    kind: n.kind,
    topic: n.topic,
    status: n.status,
    pin: n.pin,
    aliases: n.aliases,
    tags: n.tags,
    sources: n.sources,
    revision: n.revision,
    from: Number.isFinite(n.from) ? n.from : null,
    until: Number.isFinite(n.until) ? n.until : null,
    freshness: n.freshness,
    warnings: n.assessment?.warnings ?? [],
    verified: n.attributes.memory_verified_body,
    offset: n.text.length - n.body.length,
    bytes: hash(n.text),
  };
}
type Row = ReturnType<typeof project>;
interface Index {
  schema: number;
  key: string;
  commit: string;
  at: number;
  next: number;
  sourceDigest: string;
  stamp: string;
  code: { stamp: string; paths: string[] };
  rows: Row[];
}
function file(b: Binding) {
  return join(
    b.settings.home,
    "hook-index",
    b.project.id + "-" + hash(b.location.tree + "\0" + b.client).slice(0, 20) + ".json",
  );
}

async function restore(b: Binding, cache: Index, now: number) {
  if (
    cache.schema !== 2 ||
    cache.key !== b.key ||
    cache.commit !== b.location.commit ||
    cache.at > now ||
    cache.next <= now ||
    cache.stamp !== vaultStamp(b) ||
    sourceStamp(b.location.tree, cache.code.paths) !== cache.code.stamp
  )
    return;
  const scopes = scopeNames(b);
  const notes: Note[] = [];
  for (const row of cache.rows) {
    if (
      !scopes.includes(row.scope) ||
      !relativeSource(row.path) ||
      !row.path.startsWith(row.scope + "/Notes/")
    )
      return;
    const text = readFileSync(join(b.settings.config.vault_path, row.path), "utf8");
    if (hash(text) !== row.bytes) return;
    const body = text.slice(row.offset);
    const review = row.status === "review" ? await parseNote(row.scope, row.path, text) : undefined;
    if (typeof review === "string") return;
    notes.push({
      ...row,
      text,
      body,
      heads: headings(body),
      review: review?.review,
      from: row.from ?? -Infinity,
      until: row.until ?? Infinity,
      attributes: { memory_verified_body: row.verified },
      assessment: {
        warnings: row.warnings,
        changed: [],
        missing: [],
        unknown: [],
        cases: [],
        blobs: [],
        proof: "",
      },
    });
  }
  // Recheck source content periodically even when all stat fields match.
  if (now - cache.at >= 60000) {
    const files = new SourceFiles(b.location.tree);
    for (const path of cache.code.paths) files.get({ type: "local", path });
    if (files.contents() !== cache.sourceDigest) return;
    cache.at = now;
    save(b, cache);
  }
  return {
    notes,
    stamp: cache.stamp,
    code: cache.code,
    skipped: { invalid: 0, duplicate: 0, sensitive: 0, unreadable: 0 },
  };
}
function save(b: Binding, data: Index) {
  writeJson(file(b), { checksum: hash(JSON.stringify(data)), data });
}
export async function hookCatalog(b: Binding, now: number) {
  readable(b);
  const path = file(b);
  const cache = readOptional<{ checksum: string; data: Index }>(path);
  if (cache?.data) {
    try {
      if (cache.checksum !== hash(JSON.stringify(cache.data))) throw Error("invalid cache");
      const view = await restore(b, cache.data, now);
      if (view) {
        readable(b);
        return view;
      }
    } catch {
      /* A removed, old or damaged index is just a cache miss. */
    }
  }
  const view = await catalogFor(b, now, true);
  try {
    const eligible =
      view.notes.length >= 64 &&
      !Object.values(view.skipped).some(Boolean) &&
      !view.notes.some((n) => n.assessment?.unknown.some((v) => v.endsWith(":unavailable")));
    if (!eligible) {
      if (cache) rmSync(path, { force: true });
      return view;
    }
    const next = view.notes.reduce(
      (min, n) =>
        Math.min(min, n.from > now ? n.from : Infinity, n.until > now ? n.until : Infinity),
      now + 24 * 60 * 60000,
    );
    const data: Index = {
      schema: 2,
      sourceDigest: view.sourceDigest!,
      key: b.key,
      commit: b.location.commit,
      stamp: view.stamp,
      code: view.code,
      at: now,
      next,
      rows: view.notes.map(project),
    };
    save(b, data);
  } catch {
    /* The index is optional and never authoritative. */
  }
  return view;
}
