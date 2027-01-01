import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { digest } from "../src/core/text.js";
import { md } from "./fixture.js";
import { vaultExcludes } from "../src/git/vault.js";
import { undo } from "../src/history/undo.js";
import { create, replace, writing } from "./writing.js";

describe("A note must be recoverable before a change is published", () => {
  it("rejects generated content that cannot be read back in full, including JSON escaping", async () => {
    const x = await writing();
    await expect(x.apply(create("本文が長い", "あ".repeat(22_000)))).rejects.toMatchObject({
      status: "too_large",
    });
    expect(x.snapshot()).toHaveLength(0);
    const created = await x.apply(create("本文", "元の内容"));
    const before = x.snapshot();
    await expect(
      x.apply({
        ...(await x.target(String(created.id))),
        action: "update",
        reason: "追記",
        edits: [replace("元の内容", '"'.repeat(34_000))],
      }),
    ).rejects.toMatchObject({ status: "too_large" });
    expect(x.snapshot()).toEqual(before);
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("2");
  });
  it("prioritizes the full text if an edit makes a related principle stale at the read limit", async () => {
    const x = await writing();
    const examples = ["n_lesson01", "n_lesson02"].map((id, i) => {
      const text = md(
        id,
        { memory_kind: "lesson", memory_sources: ["incident:" + i] },
        "# Test " + i + "\noriginal\n",
      );
      x.write("lesson" + i + ".md", text);
      return { ref: "note:" + id, proof: "note:" + id + "@rev_" + digest(text) };
    });
    const body = "# 条件\n確認する\n";
    x.write(
      "rule.md",
      md(
        "n_rule1234",
        {
          memory_kind: "principle",
          memory_sources: examples.map((v) => v.ref),
          memory_verified_blobs: examples.map((v) => v.proof),
          memory_verified_body: digest(body),
        },
        body,
      ),
    );
    const read = await x.read("n_lesson01");
    expect(read.related[0].warnings).toEqual([]);
    const text = "x".repeat(65_534 - Buffer.byteLength(JSON.stringify(read)) + "original".length);
    const edit = await x.apply({
      ...(await x.target(read.id)),
      action: "update",
      reason: "例を更新",
      edits: [replace("original", text)],
    });
    expect(edit.status).toBe("applied");
    expect((await x.read("n_rule1234")).warnings).toContain("[STALE]");
    const after = await x.read(read.id);
    expect(after.text).toContain(text);
    expect(after.related).toEqual([]);
  });
  it("preserves a human app.sqlite.md and nested Handoffs notes across retirement and undo, even on the original v1 store", async () => {
    const x = await writing();
    const exclude = join(x.home, "vault.git/info/exclude");
    writeFileSync(
      exclude,
      ".obsidian/\n.trash/\n.*\n/Projects/*/Index.md\nHandoffs/\n*.tmp\n*.lock\n*.sqlite*\n*.db\n",
    );
    const text = "# リリース前のメモ\r\n人が残した理由がここにある。\r\n";
    const file = x.write("app.sqlite.md", text);
    const first = (await x.reader.recall({ context: x.context })).items[0];
    x.write("Handoffs/手書き.md", "消さないで");
    const retired = await x.apply({
      ...(await x.target(first.id)),
      action: "retire",
      reason: "役割を終えた",
    });
    expect(retired.status).toBe("applied");
    expect(readFileSync(exclude, "utf8")).toBe(vaultExcludes);
    expect(existsSync(file)).toBe(false);
    expect(x.vgit("show", "HEAD^:Projects/kite/Notes/Handoffs/手書き.md")).toBe("消さないで");
    expect(x.vgit("show", "HEAD^:Projects/kite/Notes/app.sqlite.md")).toBe(text.slice(0, -2));
    await undo(x.home, String(retired.change_id), false);
    await undo(x.home, String(retired.change_id), true);
    expect(readFileSync(file, "utf8")).toBe(text);
  });
  it("never overwrites a note ignored by custom rules or partially applies a change with ignored destinations", async () => {
    const x = await writing();
    const text = "# 個人メモ\n個別事情";
    const file = x.write("local.md", text);
    const id = (await x.reader.recall({ context: x.context })).items[0].id;
    const exclude = join(x.home, "vault.git/info/exclude");
    const initial = readFileSync(exclude, "utf8");
    const request = { ...(await x.target(id)), action: "retire", reason: "統合済み" };
    for (const rule of ["local.md", "Archive/", "Changes/"]) {
      const custom = initial + rule + "\n";
      writeFileSync(exclude, custom);
      await expect(x.apply(request)).rejects.toMatchObject({ status: "conflict" });
      expect(readFileSync(exclude, "utf8")).toBe(custom);
      expect(readFileSync(file, "utf8")).toBe(text);
      expect(existsSync(join(x.home, "pending.json"))).toBe(false);
      expect(x.snapshot()).toHaveLength(1);
    }
    writeFileSync(exclude, initial);
    expect(await x.apply(create("再試行"))).toMatchObject({
      status: "applied",
      change_id: "CH-001",
    });
  });
});
