import { readable } from "../state/pending.js";
import { digest, hash } from "./text.js";
import { collisions } from "./select.js";
import { SourceFiles, source } from "./sources.js";
import type { Binding } from "../scope/binding.js";
import type { Note } from "../vault/markdown.js";
import { caseVersion } from "../vault/case-version.js";
import { current, scan, type Catalog } from "../vault/scan.js";

export interface Assessment {
  changed: string[];
  missing: string[];
  unknown: string[];
  cases: string[];
  warnings: string[];
  blobs: string[];
  proof: string;
}
function baseline(n: Note) {
  const values = new Map<string, string>();
  const keys = (n.attributes.memory_verified_blobs ?? []) as string[];
  for (const entry of keys) {
    const idx = entry.lastIndexOf("@");
    const key = entry.slice(0, idx),
      value = entry.slice(idx + 1);
    if (
      idx < 1 ||
      values.has(key) ||
      !(key.startsWith("note:") ? /^rev_[0-9a-f]{12}$/ : /^[0-9a-f]{12}$/).test(value)
    )
      return new Map<string, string>();
    values.set(key, value);
  }
  return values;
}
export function inspection(b: Binding, view: Catalog, now: number) {
  const files = new SourceFiles(b.location.tree);
  const byId = new Map(view.notes.map((n) => [n.id, n]));
  const conflicts = collisions(view.notes.filter((n) => current(n, now)));
  const versions = new Map<string, string>();
  async function assess(n: Note) {
    const previous = baseline(n);
    const a: Assessment = {
      changed: [],
      missing: [],
      unknown: [],
      cases: [],
      warnings: [],
      blobs: [],
      proof: "",
    };
    const proofs: unknown[] = [];
    const expected = new Set<string>();
    function compare(key: string, value: string | undefined, missing = false) {
      expected.add(key);
      if (value !== undefined) a.blobs.push(key + "@" + value);
      if (!previous.has(key)) a.unknown.push(key + ":unverified");
      else if (missing) a.missing.push(key);
      else if (!value) a.unknown.push(key + ":unavailable");
      else if (previous.get(key) !== value) a.changed.push(key);
    }
    for (const key of new Set(n.sources)) {
      const ref = source(key);
      if (ref.type === "external") continue;
      if (ref.type === "local" && n.scope !== "Shared") {
        const observed = files.get(ref);
        const ok = observed.state === "ok";
        proofs.push([key, ok ? hash(observed.text) : observed.state]);
        compare(key, ok ? digest(observed.text) : undefined, observed.state === "missing");
      } else if (ref.type === "case" && n.kind === "principle") {
        const other = byId.get(ref.id);
        if (!other || other.scope !== n.scope) {
          const uncertain = view.uncertain.has(n.scope) || view.duplicates.has(ref.id);
          compare(key, undefined, !uncertain);
          proofs.push([key, uncertain ? "uncertain" : "absent"]);
          continue;
        }
        if (other.kind !== "lesson" || !current(other, now)) {
          compare(key, undefined);
          proofs.push([key, "ineligible", other.revision]);
          continue;
        }
        const check = other.assessment ?? (await assess(other));
        const peerConflict = conflicts.has(other.id);
        if (other.status === "review") a.warnings.push("[REVIEW]");
        if (peerConflict) a.warnings.push("[CONFLICT]");
        a.cases.push(other.id);
        let rev = versions.get(other.id);
        if (!rev) {
          rev = await caseVersion(other);
          versions.set(other.id, rev);
        }
        compare(key, rev);
        proofs.push([key, other.path, hash(other.text), check.proof, peerConflict]);
        for (const path of check.missing) a.missing.push(key + " → " + path);
        for (const path of check.changed) a.changed.push(key + " → " + path);
        if (other.sources.some((x) => source(x).type !== "external") && other.freshness === null)
          a.unknown.push(key + ":case_unverified");
      } else {
        a.unknown.push(key + ":invalid_source");
        proofs.push([key, "invalid"]);
      }
    }
    if (n.kind === "principle" && a.cases.length < 2) a.unknown.push("insufficient_cases");
    if (!expected.size) a.unknown.push("no_local_baseline");
    if (previous.size !== expected.size || [...previous.keys()].some((k) => !expected.has(k)))
      a.unknown.push("source_set");
    if (n.attributes.memory_verified_body !== digest(n.body)) a.unknown.push("body_unverified");
    if (!current(n, now)) a.unknown.push("outside_period");
    a.warnings = [...new Set(a.warnings)];
    a.proof = hash(
      JSON.stringify([
        proofs,
        conflicts.get(n.id) ? [...conflicts.get(n.id)!] : [],
        current(n, now),
      ]),
    );
    n.assessment = a;
    n.freshness = a.missing.length
      ? "stale_missing"
      : a.changed.length
        ? "stale_modified"
        : a.unknown.length
          ? null
          : "fresh";
    return a;
  }
  return { assess, files };
}
export async function catalogFor(b: Binding, now: number, stamps?: boolean) {
  readable(b);
  const view = await scan(b, stamps);
  const { assess, files } = inspection(b, view, now);
  for (const note of view.notes) if (!note.assessment) await assess(note);
  readable(b);
  return {
    ...view,
    code: files.fingerprint(),
    sourceDigest: stamps ? files.contents() : undefined,
  };
}
