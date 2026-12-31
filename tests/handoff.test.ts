import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { git } from "../src/git/run.js";
import { handleHook } from "../src/hook/handle.js";
import { ag } from "./fixture.js";
import { writing } from "./writing.js";
const hand = { action: "handoff", done: "調査済み", unknown: "本番は未確認", next: "件数を確認" };
describe("T09 — time-limited handoffs", () => {
  it("sends changed AG previews, caps at two and withdraws only one across products, outside Git", async () => {
    const x = await writing(),
      now = Date.now();
    const trigger = (i: number) =>
      handleHook(x.home, "antigravity", ag(x.repo, "同じ", i), now + i);
    expect(await trigger(0)).not.toContain("[HANDOFF]");
    for (const [i, key] of ["first", "second", "third"].entries()) {
      expect(await x.apply({ ...hand, next: key, request_id: key }, now + i)).toMatchObject({
        status: "applied",
        request_id: key,
      });
    }
    const y = x.service(x.repo, "claude-code");
    const r = await y.recall({}, {}, now + 3);
    expect(r.status).toBe("ok");
    expect(r.handoffs?.map((h) => h.request_id)).toEqual(["third", "second"]);
    expect((await y.recall({ task: "案件" }, {}, now + 3)).handoffs).toBeUndefined();
    expect((await y.recall({ paths: ["file"] }, {}, now + 3)).handoffs).toBeUndefined();
    expect(await trigger(4)).toContain("[HANDOFF] third");
    expect(await trigger(5)).toBe("");
    await expect(x.apply({ action: "handoff", withdraw: "first" }, now + 6)).rejects.toMatchObject({
      status: "not_available",
    });
    expect(await x.apply({ action: "handoff", withdraw: "third" }, now + 7)).toMatchObject({
      withdrawn: "third",
    });
    expect(await trigger(8)).toContain("[HANDOFF] second");
    expect((await y.recall({}, {}, now + 9)).handoffs).toHaveLength(1);
    const end = now + 1 + 168 * 3600_000;
    expect((await y.recall({}, {}, end - 1)).handoffs).toHaveLength(1);
    expect((await y.recall({}, {}, end)).handoffs).toBeUndefined();
    expect(x.vgit("status", "--porcelain")).toBe("");
    expect(x.vgit("rev-list", "--count", "HEAD")).toBe("1");
  }, 40000);
  it("separates branches, detached HEADs, linked worktrees, rewritten history and explicit expiry", async () => {
    const x = await writing(),
      now = Date.now();
    const first = git(x.repo, ["rev-parse", "HEAD"]);
    x.code("a", "2");
    const second = git(x.repo, ["rev-parse", "HEAD"]);
    const list = async (path = x.repo, t = now) =>
      (await x.service(path).recall({}, {}, t)).handoffs;
    const until = new Date(now + 50000).toISOString();
    await x.apply({ ...hand, until }, now);
    expect(await list(x.repo, now + 50000)).toBeUndefined();
    await expect(x.apply({ ...hand, next: "あ".repeat(49) }, now)).rejects.toMatchObject({
      status: "rejected",
    });
    await expect(x.apply({ ...hand, until: "2027-01-01" }, now)).rejects.toMatchObject({
      status: "rejected",
    });
    x.code("b", "3");
    expect(await list()).toHaveLength(1);
    const linked = join(x.root, "別 tree");
    git(x.repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    expect(await list(linked)).toBeUndefined();
    git(x.repo, ["switch", "-qc", "other"]);
    expect(await list()).toBeUndefined();
    git(x.repo, ["switch", "--detach", second]);
    expect(await list()).toBeUndefined();
    const detached = await x.reader.recall({}, {}, now);
    await x.apply({ ...hand, context: detached.context }, now);
    expect(await list()).toHaveLength(1);
    git(x.repo, ["switch", "--detach", first]);
    expect(await list()).toBeUndefined();
    git(x.repo, ["branch", "-f", "main", first]);
    git(x.repo, ["switch", "main"]);
    expect(await list()).toBeUndefined();
  }, 40000);
});
