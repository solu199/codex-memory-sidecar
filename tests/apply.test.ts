import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { bind } from "../src/cli/admin.js";
import { ApplyService } from "../src/mcp/apply.js";
import { pendingPath } from "../src/state/pending.js";
import { md } from "./fixture.js";
import { writing, create, replace } from "./writing.js";

describe("T07 T08 — long-term changes", () => {
  it("isolates human snapshots, commits with a local identity and preserves unrelated index entries", async () => {
    const x = await writing();
    const root = "Projects/kite/";
    const a = x.write("仕分け ＆ 設定.md", "仕分けの基本\r\n原文\r\n");
    x.write("作業中.md", "別件の下書き", "Projects/blue/Notes");
    x.write("個人用.md", "下書き", "Shared/Notes");
    x.write(".secret.md", "ignore");
    x.write("mock.md", "FAKE_PASSWORD=" + "s".repeat(14));
    x.write("手書き.md", "index", root);
    x.vgit("add", "--", "Projects/blue/Notes/作業中.md");
    const staged = x.vgit("ls-files", "--stage", "--", "Projects/blue");
    const n = (await x.reader.recall({ context: x.context })).items[0];
    const args = {
      ...(await x.target(n.id)),
      action: "update",
      ensure_id: true,
      reason: "人が書いたノートに採番",
    };
    const result = await x.apply(args);
    expect(result).toMatchObject({
      status: "applied",
      change_id: "CH-001",
      body_changed: false,
      previous_revision: args.revision,
      id_map: { [n.id]: result.id },
    });
    expect(readFileSync(a, "utf8")).toMatch(
      /^---\r\nmemory_id: .*\r\n---\r\n仕分けの基本\r\n原文\r\n$/,
    );
    expect(x.vgit("log", "-3", "--format=%s").split("\n")).toEqual([
      "ai(codex): 人が書いたノートに採番 [CH-001]",
      "human: obsidian edits",
      "init: empty memory vault",
    ]);
    expect(x.vgit("log", "-1", "--format=%an <%ae>")).toBe(
      "Memory Sidecar <memory-sidecar@localhost>",
    );
    expect(x.vgit("ls-tree", "-r", "--name-only", "HEAD")).toBe(root + "Notes/仕分け ＆ 設定.md");
    expect(x.vgit("ls-files", "--stage", "--", "Projects/blue")).toEqual(staged);
    expect(readdirSync(join(x.vault, root, "Changes"))).toEqual([]);
    const target = await x.target(String(result.id));
    expect(await x.apply({ ...args, ...target })).toMatchObject({ status: "unchanged" });
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("3");
    const updated = await x.apply({
      ...target,
      action: "update",
      edits: [replace("原文", "訂正文")],
      reason: "訂正",
    });
    expect(updated).toMatchObject({ status: "applied", change_id: "CH-002", body_changed: true });
    expect(updated.obsidian_uri).toContain("obsidian://open?vault=");
    expect(x.vgit("ls-files", "--stage", "--", "Projects/blue")).toEqual(staged);
    expect(readdirSync(join(x.vault, root, "Changes"))).toEqual(["CH-002.md"]);
    expect(x.vgit("remote")).toBe("");
    expect(existsSync(join(x.vault, ".git"))).toBe(false);
  }, 45000);
  it("holds a human move across scopes without staging either side", async () => {
    const x = await writing();
    const path = x.write("移動.md", md("n_00000000"));
    await x.apply(create("本番"));
    renameSync(path, join(x.vault, "Shared/Notes/移動.md"));
    const head = x.vgit("rev-parse", "HEAD");
    await expect(x.apply(create("別の判断"))).rejects.toMatchObject({ status: "conflict" });
    expect(x.vgit("rev-parse", "HEAD")).toBe(head);
    expect(x.vgit("diff", "--cached", "--name-only")).toBe("");
  }, 30000);
  it("verifies exact ATX sources and unchanged body, skips no-op commits, warns without requiring keep_next", async () => {
    const x = await writing();
    x.code();
    const text = "# 判断\r\n本番は1人で承認\r\n\r\n## 次の一手\r\n設定を見る。\r\n";
    const file = x.write(
      "本番.md",
      "---\r\nmemory_id: n_12345678\r\nmemory_kind: fact\r\nowner_team: '当番' # 人が管理\r\nmemory_sources: ['release.md#本番']\r\n---\r\n" +
        text,
    );
    const verify = async () =>
      x.apply({ action: "verify", ...(await x.target("n_12345678")), reason: "確認" });
    expect(await verify()).toMatchObject({
      status: "applied",
      freshness: "fresh",
      body_changed: false,
      change_id: "CH-001",
    });
    expect(readFileSync(file, "utf8")).toContain("owner_team: '当番' # 人が管理\r\n");
    expect(readFileSync(file, "utf8").endsWith(text)).toBe(true);
    expect((await verify()).status).toBe("unchanged");
    expect(readdirSync(join(x.vault, "Projects/kite/Changes"))).toEqual([]);
    x.code("release.md", "# 本番\n承認は2人\n");
    expect(await x.read("n_12345678")).toMatchObject({ freshness: "stale_modified" });
    const result = await x.apply({
      action: "update",
      ...(await x.target("n_12345678")),
      edits: [replace("1人", "2人")],
      reason: "設定にあわせる",
    });
    expect(result).toMatchObject({
      change_id: "CH-002",
      freshness: "fresh",
      warnings: [expect.stringContaining("次の一手")],
    });
    expect(readFileSync(file, "utf8").endsWith(text.replace("1人", "2人"))).toBe(true);
  }, 45000);
  it("honours review, requires evidence on activation and cleans leftover human review on the next edit", async () => {
    const x = await writing();
    writeFileSync(join(x.repo, "case.txt"), "first");
    const data = { ...create("報告"), kind: "lesson", sources: ["case.txt"] };
    await expect(x.apply(data)).rejects.toMatchObject({ status: "conflict" });
    const created = await x.apply({
      ...data,
      reason: "再現条件を確認する",
      edits: [{ op: "frontmatter", set: { memory_status: "review" } }],
    });
    const id = String(created.id),
      a = await x.target(id);
    expect(await x.read(id)).toMatchObject({
      memory_status: "review",
      memory_review: "再現条件を確認する",
      freshness: null,
    });
    await expect(x.apply({ ...a, action: "verify", reason: "未確認" })).rejects.toMatchObject({
      status: "rejected",
    });
    const release = {
      action: "update",
      reason: "再現確認",
      edits: [{ op: "frontmatter", set: { memory_status: "active" } }],
    };
    await expect(x.apply({ ...a, ...release })).rejects.toMatchObject({ status: "conflict" });
    x.code("case.txt", "first");
    expect(await x.apply({ ...(await x.target(id)), ...release })).toMatchObject({
      freshness: "fresh",
    });
    expect((await x.read(id)).text).not.toContain("memory_review");
    const reason = "反例の条件を次回確認";
    await x.apply({
      ...(await x.target(id)),
      action: "update",
      reason,
      edits: [{ op: "frontmatter", set: { memory_status: "review" } }],
    });
    const file = join(x.vault, String(created.path)),
      manual = readFileSync(file, "utf8").replace(
        /memory_status: .*review.*/,
        "memory_status: active",
      );
    expect(manual).toContain("memory_review");
    writeFileSync(file, manual);
    expect(await x.read(id)).toMatchObject({ memory_review: null, memory_status: "active" });
    await x.apply({
      ...(await x.target(id)),
      action: "update",
      reason: "分類",
      edits: [{ op: "frontmatter", add: { tags: ["確認"] } }],
    });
    expect(readFileSync(file, "utf8")).not.toContain("memory_review");
  }, 60000);
});

describe("T11 — concurrent and interrupted writes", () => {
  it("rechecks exact bytes, path, evidence, context and binding before writing", async () => {
    const x = await writing();
    x.code("rule.txt", "one");
    const id = "n_abcdefgh",
      original = md(id, { memory_sources: ["rule.txt"] }, "本番\r\n例外"),
      file = x.write("注意.md", original);
    const edit = { action: "update", id, reason: "条件変更", edits: [replace("本番", "公開")] };
    await expect(x.apply({ ...edit, revision: "rev_000000000000" })).rejects.toMatchObject({
      status: "changed",
    });
    const input = { ...edit, ...(await x.target(id)) };
    writeFileSync(file, original.replace("\r\n", "\n"));
    await expect(x.apply(input)).rejects.toMatchObject({ status: "changed" });
    writeFileSync(file, original);
    writeFileSync(join(x.repo, "rule.txt"), "two");
    await expect(x.apply(input)).rejects.toMatchObject({ status: "changed" });
    writeFileSync(join(x.repo, "rule.txt"), "one");
    renameSync(file, join(x.vault, "Projects/kite/Notes/新題.md"));
    await expect(x.apply(input)).rejects.toMatchObject({ status: "changed" });
    await bind("unbind", x.repo, { home: x.home, yes: true });
    await expect(x.apply(input)).rejects.toMatchObject({ status: "scope_unbound" });
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("1");
  }, 30000);
  it("accepts one of two concurrent revisions and replays the receipt after a lost response", async () => {
    const x = await writing();
    const id = "n_aaaabbbb";
    x.write("判断.md", md(id, {}, "今は A"));
    const other = x.service(x.repo),
      y = new ApplyService(other);
    const a = await x.target(id),
      b = await other.read({ id });
    const req = {
      action: "update",
      request_id: "same-1",
      reason: "訂正",
      edits: [replace("A", "B")],
    };
    const requests = [
      { ...a, ...req },
      { ...req, request_id: "different", context: b.context, id, revision: b.revision },
    ];
    const result = await Promise.allSettled([x.writer.apply(requests[0]), y.apply(requests[1])]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(result.find((r) => r.status === "rejected")).toMatchObject({
      reason: { status: "changed" },
    });
    const i = result.findIndex((r) => r.status === "fulfilled"),
      won = result[i];
    const replay = { ...requests[i], context: b.context };
    expect(await y.apply(replay)).toEqual(won.status === "fulfilled" ? won.value : null);
    await expect(y.apply({ ...replay, reason: "別の理由" })).rejects.toMatchObject({
      status: "rejected",
    });
    expect(x.vgit("log", "--format=%s").match(/\[CH-/g)).toHaveLength(1);
  }, 35000);
  it.each(["replaced", "committed"])(
    "resumes only exact committed receipts after %s",
    async (stage) => {
      const x = await writing();
      const input = { ...create("中断"), context: x.context, request_id: "once" };
      const test = new ApplyService(x.reader, (phase) => {
        if (phase === stage) throw Error("synthetic interruption");
      });
      await expect(test.apply(input)).rejects.toMatchObject({ status: "recovery_required" });
      expect(existsSync(pendingPath(x.home))).toBe(true);
      await expect(x.reader.recall({ context: x.context })).rejects.toMatchObject({
        status: "recovery_required",
      });
      if (stage === "replaced") {
        await expect(x.apply(create("他の変更"))).rejects.toMatchObject({
          status: "recovery_required",
        });
        expect(x.vgit("log", "--format=%s")).toBe("init: empty memory vault");
      } else {
        expect(await x.apply(input)).toMatchObject({ change_id: "CH-001", status: "applied" });
        expect(existsSync(pendingPath(x.home))).toBe(false);
        expect(x.vgit("rev-list", "--count", "HEAD")).toBe("2");
      }
    },
    30000,
  );
});
