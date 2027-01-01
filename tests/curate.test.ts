import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { it, expect, describe } from "vitest";
import { clients } from "../src/core/protocol.js";
import { ApplyService } from "../src/mcp/apply.js";
import { md } from "./fixture.js";
import { create, replace, writing } from "./writing.js";

describe("T10 — curation", () => {
  it("keeps aliases, sources, links and exceptions, follows old IDs without silently accepting stale revisions", async () => {
    const x = await writing();
    const a = "n_00000001",
      b = "n_00000002";
    x.write(
      "A.md",
      md(
        a,
        { memory_kind: "decision", memory_topic: "試験", memory_sources: ["issue:01"] },
        "# 方針\n1人が実施",
      ),
    );
    x.write(
      "B.md",
      md(
        b,
        {
          memory_kind: "decision",
          memory_topic: "試験",
          memory_sources: ["issue:02"],
          aliases: ["旧"],
          tags: ["manual"],
        },
        "# 別名\n[[準備]]\n\n## 例外\n緊急時は別途判断。\n",
      ),
    );
    const before = await x.target(a),
      other = await x.target(b);
    expect((await x.reader.search({ mode: "conflicts" })).items).toHaveLength(2);
    const data = {
      ...before,
      action: "merge",
      reason: "同じ条件の重複",
      edits: [replace("1人", "2人")],
      others: [{ id: b, revision: other.revision }],
    };
    await expect(
      x.apply({ ...data, others: [{ id: b, revision: "rev_000000000000" }] }),
    ).rejects.toMatchObject({ status: "changed" });
    const result = await x.apply(data);
    expect(result).toMatchObject({ status: "applied", id_map: { [b]: a } });
    const merged = await x.read(b);
    expect(merged).toMatchObject({ id: a, replaced_from: b, sources: ["issue:01", "issue:02"] });
    for (const str of ["2人が実施", "[[準備]]", "緊急時は別途判断。", "旧", "別名", "manual"])
      expect(merged.text).toContain(str);
    expect((await x.reader.search({ mode: "conflicts" })).items).toHaveLength(0);
    expect(readdirSync(join(x.vault, "Projects/kite/Archive"))).toHaveLength(1);
    const retired = await x.apply({
      ...(await x.target(a)),
      action: "retire",
      reason: "試験の終了",
      sources: ["issue:10"],
    });
    expect(readFileSync(join(x.vault, String(retired.path)), "utf8")).toContain("memory_status");
    await expect(x.read(b)).rejects.toMatchObject({ status: "not_available" });
    expect((await x.reader.recall({})).items).toHaveLength(0);
    await expect(
      x.apply(
        create(
          "題名変更",
          merged.text
            .split(/\r?\n---\r?\n/)[1]
            .split("\n")
            .slice(1)
            .join("\n")
            .trim(),
        ),
      ),
    ).rejects.toMatchObject({ status: "conflict" });
  }, 45000);
  it("prevents title, topic and human-retirement duplicates, not alias/body-only matches; protects Shared", async () => {
    const x = await writing({ "shared-read": true });
    x.write(
      "test.md",
      md("n_case0001", { memory_topic: "qa", aliases: ["other"] }, "# Ｔｅｓｔ\n例"),
    );
    x.write("無題.md", "other は見送った");
    x.write("old.md", md("n_history1", { memory_status: "retired" }, "# 昔\n旧結論"));
    x.write("共通.md", md("n_shared01"), "Shared/Notes");
    await expect(x.apply(create("test"))).rejects.toMatchObject({ status: "conflict" });
    await expect(
      x.apply({ ...create("new"), edits: [{ op: "frontmatter", set: { memory_topic: "qa" } }] }),
    ).rejects.toMatchObject({ status: "conflict" });
    await expect(x.apply(create("昔2", "旧結論"))).rejects.toMatchObject({ status: "conflict" });
    await expect(x.apply({ ...create("他の希望"), scope: "shared" })).rejects.toMatchObject({
      status: "scope_unbound",
    });
    await expect(
      x.apply({ ...(await x.target("n_shared01")), action: "retire", reason: "全員" }),
    ).rejects.toMatchObject({ status: "scope_unbound" });
    expect(await x.apply(create("other"))).toMatchObject({ status: "applied" });
  }, 30000);
  it("enforces same-scope independent cases and rechecks underlying code on principle verification", async () => {
    const x = await writing({ "shared-read": true, "shared-write": true });
    x.code("a.txt", "a");
    x.code("b.txt", "b");
    const first = await x.apply({
      ...create("1件目", "Aの問題"),
      kind: "lesson",
      sources: ["a.txt"],
    });
    const same = await x.apply({
      ...create("重複", "同じ根拠"),
      kind: "lesson",
      sources: ["a.txt"],
    });
    const p = { ...create("原則", "同名なら対象を検査"), kind: "principle" };
    const refs = (...ids: unknown[]) => ids.map((id) => "note:" + id);
    await expect(x.apply({ ...p, sources: refs(first.id) })).rejects.toMatchObject({
      status: "rejected",
    });
    await expect(x.apply({ ...p, sources: refs(first.id, same.id) })).rejects.toMatchObject({
      status: "rejected",
    });
    const second = await x.apply({
      ...create("2件目", "Bの問題"),
      kind: "lesson",
      sources: ["b.txt"],
    });
    const sources = refs(first.id, second.id);
    await expect(x.apply({ ...p, sources, scope: "shared" })).rejects.toMatchObject({
      status: "rejected",
    });
    const principle = await x.apply({ ...p, sources });
    expect(principle.freshness).toBe("fresh");
    const id = String(principle.id);
    const before = await x.target(id);
    const verified = { action: "verify", reason: "再確認" };
    await x.apply({
      ...(await x.target(String(first.id))),
      action: "update",
      reason: "タグ整理",
      edits: [{ op: "frontmatter", add: { tags: ["整理済み"] } }],
    });
    await expect(x.apply({ ...before, ...verified })).rejects.toMatchObject({ status: "changed" });
    expect((await x.read(id)).freshness).toBe("fresh");
    expect((await x.reader.recall({ paths: ["a.txt"] })).items.map((n) => n.id)).toContain(id);
    x.code("b.txt", "changed");
    expect((await x.read(id)).freshness).toBe("stale_modified");
    await expect(x.apply({ ...(await x.target(id)), ...verified })).rejects.toMatchObject({
      status: "conflict",
    });
    await x.apply({ ...(await x.target(String(second.id))), ...verified });
    expect((await x.read(id)).freshness).toBe("stale_modified");
    expect(await x.apply({ ...(await x.target(id)), ...verified })).toMatchObject({
      freshness: "fresh",
    });
    await x.apply({ ...(await x.target(String(first.id))), action: "retire", reason: "条件違い" });
    expect((await x.read(id)).freshness).toBe("stale_missing");
    expect(await x.apply({ ...create("本人の希望"), scope: "shared" })).toMatchObject({
      scope: "Shared",
    });
  }, 90000);
  it("T01: 3 × 3 — each writer is visible from all readers, with workspace_path fallback", async () => {
    const x = await writing();
    const sibling = x.project("another");
    for (const client of clients) {
      const reader = x.service(sibling, client);
      const { context } = await reader.recall({ workspace_path: x.repo });
      const writer = new ApplyService(reader);
      const data = {
        ...create("判断 " + client, "読取 " + client),
        context,
        workspace_path: x.repo,
      };
      const created = await writer.apply(data);
      for (const product of clients) {
        const note = await x.service(x.repo, product).read({ id: String(created.id) });
        expect(note).toMatchObject({
          revision: created.revision,
          text: expect.stringContaining("読取 " + client),
        });
      }
    }
  }, 60000);
  it("T12: rejects malformed edits and simulated secrets before human capture", async () => {
    const x = await writing();
    for (const bad of [
      { ...create("bad"), body: "ghp_" + "a".repeat(21) },
      { ...create("bad"), kind: "fact" },
      { ...create("bad"), sources: ["../data"] },
      { ...create("bad"), edits: [{ op: "frontmatter", set: { memory_id: "n_test0001" } }] },
      {
        ...create("bad"),
        edits: [
          {
            op: "frontmatter",
            set: { memory_from: "2026-12-31T15:00:00Z", memory_until: "2026-12-31T15:00:00Z" },
          },
        ],
      },
    ])
      await expect(x.apply(bad)).rejects.toMatchObject({ status: "rejected" });
    expect(x.snapshot()).toEqual([]);
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("1");
  }, 30000);
});
