import { describe, expect, it } from "vitest";
import { parseNote, type Note } from "../src/vault/markdown.js";
import { select, top, terms } from "../src/core/select.js";
async function note(
  id: string,
  title: string,
  attrs: Record<string, unknown> = {},
  body = "判断",
  scope = "Projects/kite",
): Promise<Note> {
  const n = await parseNote(
    scope,
    scope + "/Notes/" + title + ".md",
    "---\n" + JSON.stringify({ memory_id: "n_" + id.padEnd(8, "0"), ...attrs }) + "\n---\n" + body,
  );
  if (typeof n === "string") throw Error(n);
  return n;
}
describe("shared selection", () => {
  it("keeps paths exact and expands references only once in the same scope", async () => {
    const a = await note("a", "再送", { memory_sources: ["src/Order.ts", "docs/pay.md#メモ"] });
    const b = await note("b", "注文", { memory_sources: ["note:" + a.id] });
    const c = await note("c", "内部", { memory_sources: ["note:" + b.id] });
    const d = await note("d", "共通", { memory_sources: ["note:" + a.id] }, "内容", "Shared");
    const e = await note("e", "保留", {
      memory_status: "review",
      memory_review: "要確認 src/Order.ts 次の確認",
    });
    const ns = [d, b, c, e, a];
    const paths = (p: string) => select(ns, 0, { paths: [p] }).map((x) => x.note.id);
    expect(paths("src/Order.ts")).toEqual([a.id, e.id, b.id]);
    expect(paths("src/order.ts")).toEqual([]);
    expect(paths("docs/pay.md")).toEqual([a.id, b.id]);
    expect(
      select(ns, 0, { task: "内部", paths: ["src/Order.ts"] })
        .slice(0, 4)
        .map((x) => x.note.id),
    ).toEqual([a.id, e.id, c.id, b.id]);
  });
  it("only treats equal topics or normalized real titles as conflicts", async () => {
    const a = await note("a", "ＡＢＣ　設定", { memory_topic: "deploy", aliases: ["別名"] });
    const b = await note("b", "abc 設定");
    const c = await note("c", "別名", {}, "設定を廃止した。");
    const d = await note("d", "別", { memory_topic: "deploy", memory_status: "review" });
    const ns = [
      a,
      b,
      c,
      d,
      await note("e", "無題"),
      await note("f", "Untitled"),
      await note("g", "abc 設定", {}, "本文", "Shared"),
    ];
    const result = select(ns, 0);
    expect(result.filter((x) => x.conflicts.length).map((x) => x.note.id)).toEqual([
      a.id,
      b.id,
      d.id,
    ]);
    expect(result[0].conflicts).toEqual([b.id, d.id]);
  });
  it("ranks titles, headings and body matches without inferring intent", async () => {
    const a = await note("z", "依頼", { aliases: ["Billing"] });
    const b = await note("b", "運用", {}, "## Billing rules\n本文");
    const c = await note("c", "手順", {}, "billing rules");
    const d = await note("d", "希望", { memory_topic: "review-language" });
    const items = select([c, d, a, b], 0, { task: "Billing" });
    expect(items.map((x) => x.note.id)).toEqual([a.id, b.id, c.id, d.id]);
    expect([...top(items)]).toEqual([a.id, b.id]);
    expect(select([d], 0, { task: "この差分を見て" })[0].order).toBe(0);
    expect([...terms("二重請求 API")]).toEqual(["二重", "重請", "請求", "api"]);
    expect(select([a], 0, { task: "rebilling" })[0].order).toBe(0);
  });
  it("includes start and excludes end, inventory keeps both", async () => {
    const start = "2026-01-01T00:00:00Z";
    const end = "2026-01-02T00:00:00Z";
    const a = await note("a", "期限", { memory_from: start, memory_until: end });
    expect(select([a], Date.parse(start))).toHaveLength(1);
    expect(select([a], Date.parse(end))).toHaveLength(0);
    expect(select([a], Date.parse(end), {}, true)).toHaveLength(1);
  });
});
