import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { it, expect, describe } from "vitest";
import { linksTo } from "../src/history/undo-check.js";
import { undo } from "../src/history/undo.js";
import { md } from "./fixture.js";
import { create, replace, writing } from "./writing.js";

it("recognizes links to specific notes without treating an external link or a sibling as a reference", () => {
  const from = "Projects/kite/Notes/group/Here.md",
    target = "Projects/kite/Notes/Two Words.md";
  for (const link of [
    "[[Two Words#Part]]",
    "[[Two Words\\|alias]]",
    "[read][ref]\n[ref]: ../Two%20Words.md#Part",
    "[[Two Words.md]]",
    "[[Two Words#^block|short]]",
    "[[Notes/Two Words]]",
    "[read](../Two%20Words.md#Part)",
    "[read](<../Two Words.md>)",
  ])
    expect(linksTo(link, from, target), link).toBe(true);
  for (const link of [
    "[[Three Words]]",
    "[read](https://example.invalid/Two%20Words.md)",
    "[read](Two%20Words.md)",
    "[[#Two Words]]",
    "[broken](%xy)",
  ])
    expect(linksTo(link, from, target), link).toBe(false);
});

it("preserves the file when an undo would break an Obsidian section or Markdown link", async () => {
  const x = await writing();
  const created = await x.apply(create("Target", "## Part\n残す"));
  for (const link of ["[[Target#Part]]", "[[Target.md]]", "[Target](Target.md)"]) {
    x.write("Reader.md", link);
    await expect(undo(x.home, String(created.change_id), false)).rejects.toMatchObject({
      status: "conflict",
    });
    expect(existsSync(join(x.vault, "Projects/kite/Notes/Target.md"))).toBe(true);
  }
});

it("blocks undo that would remove only the linked heading, even when the note remains", async () => {
  const x = await writing();
  const first = await x.apply(create("Target", "元の段落"));
  const update = await x.apply({
    ...(await x.target(String(first.id))),
    action: "update",
    reason: "説明追加",
    edits: [replace("元の段落", "元の段落\n\n## Part\n後から追加 ^detail")],
  });
  for (const link of ["[[Target#Part|参照]]", "[[Target#^detail]]"]) {
    x.write("Link.md", link);
    await expect(undo(x.home, String(update.change_id), false)).rejects.toMatchObject({
      status: "conflict",
    });
  }
  x.write("Link.md", "[[Target]]");
  expect(await undo(x.home, String(update.change_id), false)).toMatchObject({ status: "preview" });
});

const scope = "Projects/kite";
async function edited() {
  const x = await writing({ "shared-read": true });
  const id = "n_japan111";
  const text = md(id, {}, "# 当番\n承認者は1人\n\n手順\nその1\nその2\nその3\nその4\nその5\n参照\n");
  const path = x.write("当番 メモ.md", text);
  const b = x.write("B.md", "作業中", "Projects/blue/Notes");
  const shared = x.write("C.md", "保留", "Shared/Notes");
  x.vgit("add", "--", "Projects/blue/Notes/B.md");
  const staged = x.vgit("ls-files", "-s", "--", "Projects/blue");
  appendFileSync(b, "\nさらに追記");
  const change = await x.apply({
    ...(await x.target(id)),
    action: "update",
    reason: "人数の変更",
    edits: [replace("1人", "2人")],
  });
  expect(change.change_id).toBe("CH-001");
  const check = () => {
    expect(x.vgit("ls-files", "-s", "--", "Projects/blue")).toBe(staged);
    expect(readFileSync(b, "utf8")).toBe("作業中\nさらに追記");
    expect(readFileSync(shared, "utf8")).toBe("保留");
    expect(x.vgit("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(readdirSync(x.home).filter((p) => p.startsWith("undo-"))).toEqual([]);
  };
  return { ...x, text, path, id, check };
}
describe("T08 — detached three-way undo", () => {
  it("keeps a human edit with the exact old mtime and byte length as the undo base", async () => {
    const x = await writing();
    const id = "n_duty1111";
    const file = "Projects/kite/Notes/当番.md";
    const base = md(id, {}, "# 当番\r\n承認者は1人\r\n");
    const path = x.write("当番.md", base);
    const fixed = new Date("2020-02-01T00:00:00Z");
    utimesSync(path, fixed, fixed);
    await x.apply(create("別の希望"));
    expect(x.vgit("show", "HEAD:" + file)).toContain("1人");
    const human = base.replace("1人", "2人");
    writeFileSync(path, human);
    utimesSync(path, fixed, fixed);
    const change = await x.apply({
      ...(await x.target(id)),
      action: "update",
      reason: "担当の確認",
      edits: [replace("2人", "3人")],
    });
    expect(x.vgit("log", "-1", "--format=%s", "HEAD^")).toBe("human: obsidian edits");
    expect(x.vgit("show", "HEAD^:" + file)).toContain("2人");
    expect(x.vgit("show", "HEAD:" + file)).toContain("3人");
    await undo(x.home, String(change.change_id), false);
    await undo(x.home, String(change.change_id), true);
    expect(readFileSync(path, "utf8")).toBe(human);
  }, 60000);
  it("previews before confirming, preserves later human lines, old records, staged B and Shared", async () => {
    const x = await edited();
    const line = "人が追記した行\n";
    appendFileSync(x.path, line);
    const before = x.snapshot();
    expect(x.cli("undo", "CH-001", "--yes").info).toMatchObject({ status: "rejected" });
    const preview = x.cli("undo", "CH-001");
    expect(preview.info).toMatchObject({
      status: "preview",
      diff: expect.stringContaining("+承認者は1人"),
    });
    expect(x.vgit("log", "-1", "--format=%s")).toBe("human: obsidian edits");
    expect(x.snapshot()).toEqual(before);
    x.check();
    const result = x.cli("undo", "CH-001", "--yes");
    expect(result.info).toMatchObject({ status: "applied", change_id: "CH-002" });
    expect(readFileSync(x.path, "utf8")).toBe(x.text + line);
    expect(readdirSync(join(x.vault, scope, "Changes"))).toEqual(["CH-001.md", "CH-002.md"]);
    expect(x.vgit("log", "-1", "--format=%s")).toBe("undo: CH-001 [CH-002]");
    x.check();
    await expect(undo(x.home, "CH-001", false)).rejects.toMatchObject({ status: "not_available" });
    await expect(undo(x.home, "CH-002", false)).rejects.toMatchObject({ status: "rejected" });
  }, 60000);
  it("stops on overlapping lines without changing original files, index or leaving markers", async () => {
    const x = await edited();
    writeFileSync(x.path, x.text.replace("1人", "3人"));
    const before = x.snapshot();
    await expect(undo(x.home, "CH-001", false)).rejects.toMatchObject({ status: "conflict" });
    x.check();
    expect(x.snapshot()).toEqual(before);
    expect(readFileSync(x.path, "utf8")).not.toContain("<<<<<<<");
    expect(x.vgit("ls-files", "-u")).toBe("");
  }, 45000);
  it("invalidates the exact preview after an intervening save", async () => {
    const x = await edited();
    expect(await undo(x.home, "CH-001", false)).toMatchObject({ status: "preview" });
    appendFileSync(x.path, "\n後で追記");
    const before = x.snapshot();
    await expect(undo(x.home, "CH-001", true)).rejects.toMatchObject({ status: "changed" });
    expect(x.snapshot()).toEqual(before);
    x.check();
  }, 45000);
  it("restores a merged source and keeps a conflicting merge entirely out of the Vault", async () => {
    const x = await writing();
    const a = "n_10000000",
      b = "n_20000000";
    const path = x.write("A.md", md(a, {}, "元の判断\n手順\n"));
    const original = md(b, {}, "固有の例外\n");
    const other = x.write("B.md", original);
    async function merge() {
      const { revision } = await x.target(b);
      return x.apply({
        ...(await x.target(a)),
        action: "merge",
        others: [{ id: b, revision }],
        edits: [replace("元の", "統合した")],
        reason: "統合",
      });
    }
    await merge();
    expect(existsSync(other)).toBe(false);
    await undo(x.home, "CH-001", false);
    await undo(x.home, "CH-001", true);
    expect(readFileSync(other, "utf8")).toBe(original);
    expect((await x.read(b)).id).toBe(b);
    expect(readdirSync(join(x.vault, scope, "Archive"))).toEqual([]);
    await merge();
    writeFileSync(path, readFileSync(path, "utf8").replace("統合した", "後の"));
    const before = x.snapshot();
    await expect(undo(x.home, "CH-003", false)).rejects.toMatchObject({ status: "conflict" });
    expect(x.snapshot()).toEqual(before);
    expect(existsSync(other)).toBe(false);
  }, 75000);
  it("holds new references and undoes silent ID promotion without deleting prose", async () => {
    const x = await writing();
    const file = x.write("無題.md", "人の本文だけ\r\n");
    const n = (await x.reader.recall({})).items[0];
    await x.apply({ ...(await x.target(n.id)), action: "update", reason: "採番", ensure_id: true });
    await undo(x.home, "CH-001", false);
    await undo(x.home, "CH-001", true);
    expect(readFileSync(file, "utf8")).toBe("人の本文だけ\r\n");
    await x.apply(create("後から参照"));
    x.write("参照.md", "[[後から参照]]");
    await expect(undo(x.home, "CH-003", false)).rejects.toMatchObject({ status: "conflict" });
  }, 50000);
});
