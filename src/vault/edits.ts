import { isDeepStrictEqual } from "node:util";
import { ensure } from "../core/protocol.js";
import type { Edit } from "../mcp/apply-schema.js";
import { type Note } from "./markdown.js";
import { newline, spliceText, type Patch } from "./patch.js";

export function editNote(n: Note, edits: Edit[], reason: string) {
  const attrs = { ...n.attributes };
  const fields = new Map<string, unknown>();
  const delta = {
    aliases: { add: new Set<string>(), remove: new Set<string>() },
    tags: { add: new Set<string>(), remove: new Set<string>() },
  };
  const patches: Patch[] = [];
  const additions = new Map<number, string[]>();
  const created = new Set<string>();
  const eol = newline(n.text);
  const adapt = (s: string) => s.replace(/\r?\n/g, eol);
  for (const edit of edits) {
    if (edit.op === "frontmatter") {
      ensure(
        Object.keys(edit.set ?? {}).length ||
          Object.keys(edit.add ?? {}).length ||
          Object.keys(edit.remove ?? {}).length,
        "属性の差分が空です。",
      );
      for (const [key, value] of Object.entries(edit.set ?? {})) {
        const name = key === "sources" ? "memory_sources" : key;
        ensure(
          !fields.has(name) || isDeepStrictEqual(fields.get(name), value),
          "同じ属性への指定が矛盾しています。",
        );
        if (name === "memory_kind") ensure(!n.kind, "種類は初回の分類時にだけ指定できます。");
        if (name === "memory_sources" && Array.isArray(value))
          ensure(value.length === new Set(value).size, "出典が重複しています。");
        fields.set(name, value);
      }
      for (const key of ["aliases", "tags"] as const)
        for (const op of ["add", "remove"] as const)
          for (const value of edit[op]?.[key] ?? []) delta[key][op].add(value);
      continue;
    }
    const hits = edit.heading === undefined ? [] : n.heads.filter((h) => h.title === edit.heading);
    ensure(hits.length < 2, "同名見出しが複数あります。");
    const h = hits[0];
    if (edit.op === "replace") {
      ensure(!edit.heading || h, "置換先の見出しがありません。");
      const from = h?.start ?? 0,
        range = n.body.slice(from, h?.end);
      const index = range.indexOf(edit.before);
      ensure(
        index !== -1 && range.indexOf(edit.before, index + 1) === -1,
        "置換前の文字列を一意に特定できません。",
      );
      ensure(edit.before !== n.body, "本文全体の置換はできません。");
      patches.push({
        from: from + index,
        to: from + index + edit.before.length,
        insert: adapt(edit.after),
      });
    } else {
      ensure(!edit.create_if_missing || !!edit.heading, "作成する見出し名が必要です。");
      let text = adapt(edit.text);
      if (edit.heading && !h) {
        ensure(
          edit.create_if_missing && !created.has(edit.heading),
          "追記先を一意に特定できません。",
        );
        created.add(edit.heading);
        text = "## " + edit.heading + eol + text;
      }
      const pos = h?.end ?? n.body.length;
      const list = additions.get(pos) ?? [];
      list.push(text);
      additions.set(pos, list);
    }
  }
  for (const [pos, blocks] of additions) {
    let prefix = n.body.slice(0, pos),
      insert = "";
    for (const s of blocks) {
      const gap =
        !prefix || prefix.endsWith(eol + eol) ? "" : prefix.endsWith("\n") ? eol : eol + eol;
      const block = gap + s + (s.endsWith("\n") ? "" : eol);
      insert += block;
      prefix += block;
    }
    if (pos < n.body.length && !insert.endsWith(eol + eol)) insert += eol;
    patches.push({ from: pos, to: pos, insert });
  }
  for (const key of ["aliases", "tags"] as const) {
    const { add, remove } = delta[key];
    ensure(![...add].some((v) => remove.has(v)), "同じ値の追加と削除はできません。");
    if (add.size || remove.size) {
      const next = n[key].filter((v) => !remove.has(v));
      for (const v of add) if (!next.includes(v)) next.push(v);
      if (!isDeepStrictEqual(next, n[key])) attrs[key] = next;
    }
  }
  for (const [k, v] of fields)
    if (v === null) delete attrs[k];
    else attrs[k] = v;
  if (fields.get("memory_status") === "review") attrs.memory_review = reason;
  if (attrs.memory_status !== "review") delete attrs.memory_review;
  const body = spliceText(n.body, patches);
  ensure(!!body.trim(), "本文が空になります。");
  const contentChanged =
    body !== n.body ||
    ["memory_kind", "memory_topic", "memory_sources", "memory_from", "memory_until"].some(
      (k) => !isDeepStrictEqual(attrs[k], n.attributes[k]),
    );
  const reactivated = n.status === "review" && fields.get("memory_status") === "active";
  return { body, attrs, contentChanged, reactivated };
}
