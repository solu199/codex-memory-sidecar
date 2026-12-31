import { describe, expect, it } from "vitest";
import { digest } from "../src/core/text.js";
import { parseNote, headings, section, temporaryId } from "../src/vault/markdown.js";

const scope = "Projects/kite";
const read = (s: string, title = "無題") => parseNote(scope, scope + "/Notes/" + title + ".md", s);
describe("Markdown 原本", () => {
  it("matches the two r6 ID and revision examples", async () => {
    expect(temporaryId(scope, "Projects/kite/Notes/夜間の問い合わせ.md")).toBe("tmp_3daa0108");
    const original =
      '---\nmemory_id: n_m3k8qx42\nmemory_kind: decision\nmemory_topic: prod-release\nmemory_pin: true\nmemory_sources:\n  - "config/release.conf"\n  - "docs/release.md#本番公開"\nmemory_verified_blobs:\n  - "config/release.conf@dc84d6e2fff1"\n  - "docs/release.md#本番公開@8c427ec324cc"\nmemory_verified_at: "2026-12-05T09:00:00+09:00"\nmemory_verified_body: "4ddce4e363cd"\ntags: [運用]\nowner_team: \'当番\'   # 人が管理\n---\n# 本番の公開条件\n\n本番は担当者1人の承認後に手動で公開する。検証環境だけ自動。\n\n## 例外\n緊急時も承認を省略しない。\n';
    for (const text of [original, original.replaceAll("\n", "\r\n")]) {
      const n = await read(text);
      expect(n).toMatchObject({
        title: "本番の公開条件",
        id: "n_m3k8qx42",
        kind: "decision",
        topic: "prod-release",
        pin: true,
        revision: "rev_4787f40edbab",
        tags: ["運用"],
        attributes: { owner_team: "当番" },
        text,
      });
      if (typeof n === "string") throw Error(n);
      expect(digest(n.body)).toBe("4ddce4e363cd");
      expect(n.sources).toEqual(["config/release.conf", "docs/release.md#本番公開"]);
    }
  });
  it("derives a stable temporary id and limits only the display title", async () => {
    const original = "\n\n注文の再送で二重請求が発生。";
    const n = await read(original);
    expect(n).toMatchObject({
      title: "〔仮題〕注文の再送で二重請求が発生。",
      tentative: true,
      kind: null,
      text: original,
      body: original,
      freshness: null,
    });
    for (const name of ["無題", "無題 2", "Untitled", "Untitled 1", "Untitled (2)"]) {
      const n = await read("再送に注意🍎".repeat(11), name);
      if (typeof n === "string") throw Error(n);
      expect(n.tentative).toBe(true);
      expect(n.title.endsWith("…")).toBe(true);
      expect(Buffer.byteLength(n.title.replace("〔仮題〕", ""))).toBeLessThanOrEqual(48);
      expect(n.title).not.toContain("�");
    }
    expect(await read("夜間は当番へ", "メモ")).toMatchObject({
      title: "メモ",
      named: true,
      pin: false,
    });
  });
  it("uses ATX headings, ignores fences and refuses ambiguous sections", async () => {
    const text = [
      "~~~ts",
      "# 偽",
      "~~~",
      "# 題名 ###",
      "## 例外",
      "A",
      "### 下位",
      "B",
      "## 次",
      "C",
    ].join("\r\n");
    expect(await read(text)).toMatchObject({ title: "題名", tentative: false });
    expect(section(text, headings(text), "例外")).toBe("## 例外\r\nA\r\n### 下位\r\nB\r\n");
    const bad = text + "\n## 例外";
    expect(section(bad, headings(bad), "例外")).toBeUndefined();
    for (const code of [
      "    print(1)",
      "```ts\nlet ok=1\n```",
      "const a = 1",
      "- item",
      "<!---->",
    ]) {
      expect(await read(code)).toMatchObject({ title: "無題", tentative: false });
    }
  });
  it("separates missing, draft, unsafe, malformed and review notes", async () => {
    expect(await read("  \n")).toBe("excluded");
    for (const s of ["draft", "retired", "superseded"])
      expect(await read("---\nmemory_status: " + s + "\n---\nA")).toBe("excluded");
    expect(await read("API_KEY = " + "x".repeat(20))).toBe("sensitive");
    for (const y of [
      "memory_id: x",
      "memory_pin: 'true'",
      "memory_status: null",
      "tags: x",
      "tags: [abc",
      "other: a\nother: b",
      "memory_kind: unknown",
      "memory_until: 2026-02-30T00:00:00Z",
      "memory_from: 2026-02-01",
      "aliases: [a, true]",
    ]) {
      expect(await read("---\n" + y + "\n---\nA")).toBe("invalid");
    }
    expect(await read("---\ninvalid")).toBe("invalid");
    expect(
      await read(
        "\ufeff---\n# comment\nmemory_status: review\nmemory_review: '保留'\naliases:\n  - abc\n  - 'c#'\n---\nA",
      ),
    ).toMatchObject({ status: "review", review: "保留", aliases: ["abc", "c#"] });
  });
});
