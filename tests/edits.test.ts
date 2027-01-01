import { it, expect, describe } from "vitest";
import { parseNote } from "../src/vault/markdown.js";
import { rewrite } from "../src/vault/frontmatter.js";
import { editNote } from "../src/vault/edits.js";
import { validateApply, type Edit } from "../src/mcp/apply-schema.js";
async function parsed(text: string) {
  const n = await parseNote("Projects/a", "Projects/a/Notes/無題.md", text);
  if (typeof n === "string") throw Error(n);
  return n;
}
async function change(text: string, edits: Edit[]) {
  const n = await parsed(text);
  const { attrs, body } = editNote(n, edits, "要確認");
  return (await rewrite(n, attrs, body)).text;
}
const diff: Edit = {
  op: "frontmatter",
  add: { tags: ["c", "b"], aliases: ["追加"] },
  remove: { tags: ["a"] },
};
describe("local edits on original UTF-8", () => {
  it.each(["\n", "\r\n"])(
    "adds the first frontmatter without changing plain bytes %j",
    async (s) => {
      const text = "\uFEFF" + "元の文章  " + s + "[[リンク]]" + s;
      const n = await parsed(text);
      const updated = await rewrite(n, { memory_id: "n_12345678" });
      expect(Buffer.from(updated.text)).toEqual(
        Buffer.from("\uFEFF---" + s + "memory_id: n_12345678" + s + "---" + s + text.slice(1)),
      );
      expect(updated.body).toBe(n.body);
    },
  );
  it.each(["\n", "\r\n"])(
    "preserves exact non-target bytes and flow/block list styles %j",
    async (eol) => {
      const original =
        "\uFEFF---\n# 先頭\ntags: [a, b] # 人のタグ\nowner_team: '当番' # 人が管理\naliases:\n  - '別名' # 保持\ncustom:\n  - tags: [a, b]\n---\n# 題\n\n原文  \n## 末尾\n[[注釈]]\n";
      const input = original.replaceAll("\n", eol);
      const expected = original
        .replace("tags: [a, b] #", "tags: [b, c] #")
        .replace("custom:", "  - 追加\ncustom:")
        .replaceAll("\n", eol);
      const output = await change(input, [diff]);
      expect(Buffer.from(output)).toEqual(Buffer.from(expected));
      expect(await change(output, [diff])).toBe(output);
    },
  );
  it("removes just a block item and retains both an inline comment and the neighboring mapping", async () => {
    const src = "---\ntags:\n - a\n - 'b' # b\nowner_team: '当番' # 人が管理\n---\n手順";
    expect(
      await change(src, [{ op: "frontmatter", remove: { tags: ["a"] }, add: { tags: ["c"] } }]),
    ).toBe(src.replace(" - a\n", "").replace("owner_team", " - c\nowner_team"));
    const noTags = await change(src, [{ op: "frontmatter", remove: { tags: ["a", "b"] } }]);
    expect((await parsed(noTags)).tags).toEqual([]);
    expect(noTags).toContain("# b\nowner_team: '当番' # 人が管理");
  });
  it("preserves quote style, BOM, inline annotations, and removes a forgotten review only on edit", async () => {
    const src =
      "\uFEFF---\r\nmemory_status: active\r\nmemory_review: 以前の保留\r\nmemory_topic: 'old' # 保持\r\nowner_team: '当番' # 人が管理\r\n---\r\n残す\r\n";
    const out = await change(src, [{ op: "frontmatter", set: { memory_topic: "it's" } }]);
    expect(out).toBe(src.replace("memory_review: 以前の保留\r\n", "").replace("'old'", "'it''s'"));
  });
  it("applies three kinds of edit to one snapshot with scoped matches and ordered new sections", async () => {
    const src =
      "---\nmemory_from: '2020-01-01T00:00:00Z'\n---\n# 条件\n## A\nbefore\n## B\nbefore\n";
    const edits: Edit[] = [
      { op: "frontmatter", set: { memory_from: null, memory_status: "review" } },
      { op: "replace", heading: "A", before: "before", after: "after" },
      { op: "append_section", heading: "A", text: "追記" },
      { op: "append_section", heading: "検証", create_if_missing: true, text: "確認" },
      { op: "append_section", heading: "例外", create_if_missing: true, text: "未確定" },
    ];
    const n = await parsed(await change(src, edits));
    expect(n.body).toBe(
      "# 条件\n## A\nafter\n\n追記\n\n## B\nbefore\n\n## 検証\n確認\n\n## 例外\n未確定\n",
    );
    expect(n.attributes).toEqual({ memory_status: "review", memory_review: "要確認" });
    for (const bad of [
      [{ op: "replace", before: "before", after: "after" }],
      [
        { op: "replace", before: "## A", after: "B" },
        { op: "replace", before: "# A", after: "C" },
      ],
      [{ op: "append_section", heading: "C", text: "x" }],
      [{ op: "frontmatter", add: { tags: ["a"] }, remove: { tags: ["a"] } }],
    ] as Edit[][])
      await expect(change(src, bad)).rejects.toMatchObject({ status: "rejected" });
  });
  it("rejects attempts to set unowned attributes or bypass the action contract", () => {
    const args = {
      action: "update",
      reason: "訂正",
      id: "n_12345678",
      revision: "rev_000000000000",
    };
    for (const field of ["memory_verified_body", "owner_team", "memory_id", "memory_review"]) {
      expect(() =>
        validateApply({ ...args, edits: [{ op: "frontmatter", set: { [field]: "spoof" } }] }),
      ).toThrow();
    }
    expect(() => validateApply({ ...args, action: "verify", edits: [diff] })).toThrow();
  });
});
