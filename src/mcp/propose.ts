import { isDeepStrictEqual } from "node:util";
import { ensure, Fault } from "../core/protocol.js";
import { digest, normalize } from "../core/text.js";
import { source } from "../core/sources.js";
import { inspection } from "../core/freshness.js";
import { collisions } from "../core/select.js";
import { verifySources } from "../git/verify.js";
import type { Binding } from "../scope/binding.js";
import { permanentId, preventRevival } from "../vault/archive.js";
import { editNote } from "../vault/edits.js";
import { rewrite } from "../vault/frontmatter.js";
import { parseNote, section, type Note } from "../vault/markdown.js";
import { current, type Catalog } from "../vault/scan.js";
import type { Apply, Edit } from "./apply-schema.js";

async function blank(a: Apply, scope: string) {
  const title = a.title!;
  ensure(
    !/[\\/:*?"<>|\p{Cc}]|[ .]$|^\.|^(?:aux|nul|prn|con|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(title) &&
      Buffer.byteLength(title) <= 200,
    "ファイル名に適した題名を指定してください。",
  );
  const body = a.body!.replaceAll("\r\n", "\n");
  const n = await parseNote(
    scope,
    scope + "/Notes/" + title + ".md",
    "# " + title + "\n\n" + body + (body.endsWith("\n") ? "" : "\n"),
  );
  ensure(
    typeof n !== "string" && n.title === title && n.named,
    "正式な題名と本文を確認してください。",
  );
  return n;
}

function mergeDetails(base: Note, others: Note[], edits: Edit[]) {
  const edited = editNote(base, edits, "");
  const add = { aliases: [] as string[], tags: [] as string[] };
  const extra: string[] = [];
  const sources = new Set((edited.attrs.memory_sources ?? []) as string[]);
  for (const n of others) {
    for (const k of ["tags", "aliases"] as const) add[k].push(...n[k]);
    if (n.named && n.title !== base.title) add.aliases.push(n.title);
    for (const s of n.sources) sources.add(s);
    const exceptions = n.heads
      .filter((h) => h.title === "例外")
      .map((h) => n.body.slice(h.content, h.end).trim());
    const links = n.body.match(/\[\[[^\]\r\n]+\]\]|\[[^\]\r\n]*\]\([^\r\n)]+\)/g) ?? [];
    for (const info of [...exceptions, ...links]) {
      if (info && !edited.body.includes(info) && !extra.includes(info)) extra.push(info);
    }
  }
  const result = edits.slice();
  if (add.aliases.length || add.tags.length) result.push({ op: "frontmatter", add });
  if (extra.length)
    result.push({
      op: "append_section",
      heading: "例外と関連資料（統合元）",
      create_if_missing: true,
      text: extra.join("\n\n"),
    });
  return { edits: result, sources: [...sources] };
}

function evidence(n: Note, view: Catalog, removed: Note[]) {
  const refs = [...n.sources];
  ensure(refs.length === new Set(refs).size, "出典の重複があります。");
  if (n.kind && n.kind !== "preference") ensure(refs.length, "出典が必要です。");
  const cases: Note[] = [];
  for (const s of n.sources) {
    const ref = source(s);
    ensure(
      ref.type !== "invalid" && !(ref.type === "local" && n.scope === "Shared"),
      "出典の範囲を確認してください。",
    );
    if (ref.type !== "case") continue;
    const other = view.notes.find((o) => o.id === ref.id && o.scope === n.scope);
    ensure(
      n.kind === "principle" &&
        other?.kind === "lesson" &&
        !removed.includes(other) &&
        other.id !== n.id,
      "同一範囲の有効な事例を指定してください。",
    );
    if (
      !n.assessment?.cases.includes(other.id) ||
      other.status !== "active" ||
      !other.sources.length ||
      other.assessment?.warnings.length ||
      n.assessment.warnings.length ||
      (other.sources.some((s) => source(s).type !== "external") && other.freshness !== "fresh")
    )
      throw new Fault("conflict", "事例の状態と直接の根拠を先に確認してください。");
    cases.push(other);
    refs.push(...other.sources);
  }
  if (n.kind === "principle") {
    const origins = new Set(
      cases.map((o) => [...new Set(o.sources.map(normalize))].sort().join("\0")),
    );
    ensure(cases.length >= 2 && origins.size >= 2, "異なる出来事に基づく2件以上の事例が必要です。");
  }
  return refs;
}

export async function propose(
  a: Apply,
  b: Binding,
  view: Catalog,
  scope: string,
  now: number,
  old: Note | undefined,
  others: Note[],
) {
  const n = old ?? (await blank(a, scope));
  const edits = a.edits ?? [];
  const merge = others.length ? mergeDetails(n, others, edits) : undefined;
  const patch = editNote(n, merge?.edits ?? edits, a.reason!);
  const { attrs, body, reactivated } = patch;
  if (!old) {
    ensure(
      attrs.memory_kind === undefined && attrs.memory_sources === undefined,
      "種類と出典は作成欄で指定してください。",
    );
    attrs.memory_kind = a.kind;
    if (a.sources?.length) attrs.memory_sources = a.sources;
  }
  if (merge?.sources.length) attrs.memory_sources = merge.sources;
  if (a.action !== "verify") attrs.memory_id = permanentId(n.id);
  else {
    ensure(n.status === "active", "保留の解除には update で active を明示してください。");
    // Verification owns only verification fields, not the human's properties.
    if (n.attributes.memory_review !== undefined) attrs.memory_review = n.attributes.memory_review;
    if (n.attributes.memory_id === undefined && !n.sources.length)
      return { note: n, warnings: [], checkRefs: [] };
  }
  let note = await rewrite(n, attrs, body);
  const substantive = !old || patch.contentChanged || reactivated || !!merge;
  const review = note.status === "review";
  const checking = !review && (substantive || a.action === "verify");
  const warnings: string[] = [];
  const peers = view.notes.filter((o) => o !== old && !others.includes(o));
  if (!old || substantive || checking) {
    const collision = collisions([...peers.filter((o) => current(o, now)), note]).get(note.id);
    if (collision?.size && (!old || !review))
      throw new Fault("conflict", "同じ話題または題名があります。統合・訂正先を確認してください。");
    await preventRevival(b, note);
  }
  if (reactivated) ensure(a.action === "update", "保留は update で解除してください。");
  if (old && n.status === "active" && review)
    ensure(!patch.contentChanged && !merge, "保留時には本文・根拠を維持してください。");
  if (!old && review) ensure(note.kind === "lesson", "新規保留は事例に限ります。");
  const probe = inspection(b, view, now);
  const observed = await probe.assess(note);
  let checkRefs: string[] = [];
  if (checking || (!old && review) || (review && patch.contentChanged)) {
    const refs = evidence(note, view, others);
    if (review) {
      ensure(
        refs.every((s) => {
          const r = source(s);
          return r.type === "external" || (r.type === "local" && probe.files.get(r).state === "ok");
        }),
        "実在する出典を指定してください。",
      );
    } else {
      checkRefs = refs;
      const values = verifySources(b, refs);
      if (values)
        for (const s of note.sources)
          if (values.has(s))
            ensure(
              observed.blobs.includes(s + "@" + values.get(s)),
              "確認中に根拠が変わりました。",
            );
      if (observed.blobs.length) {
        if (
          !isDeepStrictEqual(attrs.memory_verified_blobs, observed.blobs) ||
          attrs.memory_verified_body !== digest(body) ||
          !attrs.memory_verified_at ||
          reactivated
        ) {
          attrs.memory_verified_blobs = observed.blobs;
          attrs.memory_verified_body = digest(body);
          attrs.memory_verified_at = new Date(now).toISOString();
        }
      } else if (substantive) {
        for (const key of ["memory_verified_at", "memory_verified_body", "memory_verified_blobs"])
          delete attrs[key];
      } else warnings.push("自動照合できる出典がありません。");
      note = await rewrite(n, attrs, body);
      await probe.assess(note);
    }
  }
  const step = section(n.body, n.heads, "次の一手");
  if (old && substantive && step && step === section(note.body, note.heads, "次の一手"))
    warnings.push("既存の「次の一手」も今回の変更と整合するか確認してください。");
  return { note, warnings, checkRefs };
}
