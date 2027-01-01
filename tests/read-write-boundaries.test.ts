import { join } from "node:path";
import { readFileSync } from "node:fs";
import { expect, it, describe } from "vitest";
import { digest } from "../src/core/text.js";
import { ApplyService } from "../src/mcp/apply.js";
import { caseVersion } from "../src/vault/case-version.js";
import { editNote } from "../src/vault/edits.js";
import { rewrite } from "../src/vault/frontmatter.js";
import { parseNote } from "../src/vault/markdown.js";
import { md } from "./fixture.js";
import { writing, replace, create } from "./writing.js";

async function parse(text: string) {
  const n = await parseNote("Projects/kite", "Projects/kite/Notes/当番.md", text);
  if (typeof n === "string") throw Error(n);
  return n;
}

describe("Properties written in Obsidian", () => {
  it.each(["memory_review:", "memory_review: ''", "memory_review:   # あとで記入"])(
    "recognizes an empty reason and remains in review for %s",
    async (line) => {
      const note = await parse(
        ["---", "memory_status: review", line, "owner_team: '当番' # 人が管理", "---", "本文"].join(
          "\r\n",
        ),
      );
      expect(note.review).toBeUndefined();
      expect(note.status).toBe("review");
      const patch = editNote(
        note,
        [{ op: "frontmatter", set: { memory_status: "active" } }],
        "確認",
      );
      const result = await rewrite(note, patch.attrs);
      expect(result.status).toBe("active");
      expect(result.text).not.toContain("memory_review:");
      if (line.includes("#")) expect(result.text).toContain("# あとで記入\r\n");
      expect(result.text.endsWith("owner_team: '当番' # 人が管理\r\n---\r\n本文")).toBe(true);
    },
  );
  it("cleans up a manually reactivated multiline reason without reformatting the next field", async () => {
    const n = await parse(
      "---\nmemory_status: active\nmemory_review: | # 個人メモ\n  以前の確認点\n  追加条件\nowner: '手書き'\n---\n本文\n",
    );
    const edited = editNote(n, [{ op: "frontmatter", add: { tags: ["test"] } }], "補足");
    const result = await rewrite(n, edited.attrs);
    expect(result.text).toBe(
      "---\nmemory_status: active\n# 個人メモ\nowner: '手書き'\ntags: [test]\n---\n本文\n",
    );
  });
  it.each([
    "memory_verified_blobs: ['a.md@111111111111'] # 保持",
    "memory_verified_blobs: # 保持\n  - 'a.md@111111111111' # 確認元",
  ])("removes obsolete local verification while preserving comments %s", async (values) => {
    const n = await parse(
      ["---", values, "owner: '当番' # 無関係", "---", "現行"].join("\n").replaceAll("\n", "\r\n"),
    );
    const attrs = { ...n.attributes };
    delete attrs.memory_verified_blobs;
    const result = await rewrite(n, attrs);
    expect(result.text).not.toContain("memory_verified_blobs");
    expect(result.text).toContain("# 保持\r\n");
    if (values.includes("確認元")) expect(result.text).toContain("# 確認元\r\n");
    expect(result.text.endsWith("owner: '当番' # 無関係\r\n---\r\n現行")).toBe(true);
  });
  it("uses just the top-level tags and aliases for the case projection, including flow mappings", async () => {
    const raw = '---\n{"memory_id":"n_abc12345","owner":{"tags":["A"]}}\n---\n本文';
    const original = "rev_" + digest(raw);
    for (const candidate of [
      raw.replace('{"memory_id"', '{"aliases":[],"tags":["説明"],"memory_id"'),
      raw.replace(',"owner"', ',"tags":["a","b"],"aliases":["c"],"owner"'),
      raw.replace("]}}", ']},"aliases":["予備"],"tags":[]}'),
    ]) {
      const n = await parse(candidate);
      expect(n.revision).not.toBe(original);
      expect(await caseVersion(n)).toBe(original);
      expect(await caseVersion(await parse(candidate.replace('"A"', '"B"')))).not.toBe(original);
    }
  });
});
describe("Reading before applying", () => {
  it("serves a short section despite a large exceptions chapter; partial reads never authorize edits", async () => {
    const x = await writing(),
      id = "n_abc00000";
    x.write(
      "長文.md",
      md(id, {}, "# 方針\n## 条件\n対象は両方\n## 例外\n" + "未確認".repeat(8000)),
    );
    expect(await x.reader.read({ id, context: x.context })).toMatchObject({
      status: "too_large",
      headings: ["方針", "条件", "例外"],
    });
    const result = await x.reader.read({ id, context: x.context, section: "条件" });
    expect(result).toMatchObject({
      status: "ok",
      text: "## 条件\n対象は両方\n",
      exceptions_omitted: true,
    });
    await expect(
      x.apply({
        action: "update",
        id,
        revision: result.revision,
        edits: [replace("両方", "片方")],
        reason: "変更",
      }),
    ).rejects.toMatchObject({ status: "changed" });
  });
  it("keeps the complete snapshot when a reader then checks the same note's exceptions", async () => {
    const x = await writing(),
      id = "n_abc00001";
    const file = x.write("注意.md", md(id, {}, "# 方針\n対象は両方\n## 例外\nなし"));
    const target = await x.target(id);
    await x.reader.read({ ...target, section: "例外" });
    const data = {
      ...target,
      action: "update",
      reason: "決定変更",
      edits: [replace("両方", "片方")],
      request_id: "retry-001",
    };
    const first = await x.apply(data);
    const reader = x.service(x.project("別案件"), "antigravity");
    const fresh = await reader.recall({ workspace_path: x.repo });
    expect(await new ApplyService(reader).apply({ ...data, context: fresh.context })).toEqual(
      first,
    );
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("3");
    expect(readFileSync(file, "utf8")).toContain("片方");
  }, 30000);
  it("accepts an explicitly registered root over a different Git launch directory and still checks product targets", async () => {
    const x = await writing(),
      other = x.project("別件");
    const writer = new ApplyService(x.service(other, "codex"));
    const data = { ...create("適用先の確認"), workspace_path: x.repo };
    const metadata = (p: string) => ({ "x-codex-turn-metadata": { workspaces: { [p]: {} } } });
    await expect(writer.apply(data, metadata(other))).rejects.toMatchObject({
      status: "scope_unbound",
    });
    await expect(writer.apply({ ...data, workspace_path: other })).rejects.toMatchObject({
      status: "scope_unbound",
    });
    expect(await writer.apply(data, metadata(x.repo))).toMatchObject({
      status: "applied",
      scope: "Projects/kite",
    });
    expect(readFileSync(join(x.vault, "Projects/kite/Notes/適用先の確認.md"), "utf8")).toContain(
      "決めたこと",
    );
  }, 30000);
});
