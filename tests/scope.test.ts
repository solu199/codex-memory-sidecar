import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ag, context, fixture, start, submit } from "./fixture.js";
import { bind } from "../src/cli/admin.js";
import { handleHook } from "../src/hook/handle.js";
import { git } from "../src/git/run.js";
import { hookLifetime, queryLifetime } from "../src/state/session.js";

const blocked = { status: "scope_unbound" };
describe("scope and session resolution", () => {
  it("uses the closest registered Git directory only, follows real paths and checks the client", async () => {
    const x = await fixture({ clients: "codex" });
    const other = x.project("other");
    const neutral = x.service(x.root);
    const file = join(x.repo, "file");
    writeFileSync(file, "");
    for (const workspace_path of [
      "",
      "relative",
      file,
      other,
      x.vault,
      x.root,
      join(x.repo, "absent"),
    ]) {
      await expect(neutral.recall({ workspace_path })).rejects.toMatchObject(blocked);
    }
    const alias = join(x.root, "link");
    symlinkSync(x.repo, alias, process.platform === "win32" ? "junction" : "dir");
    const subdir = join(alias, "nested");
    mkdirSync(subdir);
    expect(await neutral.recall({ workspace_path: subdir })).toMatchObject({
      status: "no_match",
      context: expect.stringMatching(/^ctx_[a-f0-9]{12}$/),
    });
    expect((await x.service(other).recall({ workspace_path: x.repo })).status).toBe("no_match");
    await expect(
      x.service(x.repo, "claude-code").recall({ workspace_path: x.repo }),
    ).rejects.toMatchObject(blocked);
    expect(await handleHook(x.home, "antigravity", ag(x.repo, "登録外", 0))).toBe("");
  });
  it("rejects contradictory origins, metadata, products, sessions, worktrees and branches", async () => {
    const x = await fixture();
    const b = x.project("b");
    await bind("bind", b, { ...x.config, project: "b" });
    const linked = join(x.root, "worktree");
    git(x.repo, ["worktree", "add", "-q", "-b", "test", linked]);
    const aRef = context(await handleHook(x.home, "codex", start(x.repo, "c1")));
    const fromA = { threadId: "c1" };
    const args = { context: aRef };
    const svc = x.service(x.root);
    expect((await svc.recall(args, fromA)).context).toBe(aRef);
    await expect(svc.recall(args, { threadId: "c2" })).rejects.toMatchObject(blocked);
    await expect(svc.recall({ ...args, workspace_path: b }, fromA)).rejects.toMatchObject(blocked);
    for (const dir of [b, linked]) {
      expect((await x.service(dir).recall(args, fromA)).context).toBe(aRef);
      await expect(
        x.service(dir).recall({ ...args, workspace_path: dir }, fromA),
      ).rejects.toMatchObject(blocked);
    }
    await expect(x.service(x.repo, "antigravity").recall(args)).rejects.toMatchObject(blocked);
    const hint = (...dirs: string[]) => ({
      "x-codex-turn-metadata": JSON.stringify({
        workspaces: Object.fromEntries(dirs.map((d) => [d, {}])),
      }),
    });
    expect((await svc.recall({}, hint(x.repo))).status).toBe("no_match");
    await expect(svc.recall({}, hint(x.repo, b))).rejects.toMatchObject(blocked);
    await expect(svc.recall(args, hint(b))).rejects.toMatchObject(blocked);
    await expect(x.service(b).recall({ workspace_path: x.repo }, hint(b))).rejects.toMatchObject(
      blocked,
    );
    expect((await x.service(b).recall(args, hint(x.repo, b))).context).toBe(aRef);
    await expect(
      x.service(b, "claude-code", { claudeProject: b }).recall({ workspace_path: x.repo }),
    ).rejects.toMatchObject(blocked);
    await expect(
      x.service(x.repo, "claude-code", { claudeProject: b }).recall({}),
    ).rejects.toMatchObject(blocked);
    git(x.repo, ["checkout", "-q", "-b", "new-branch"]);
    await expect(svc.recall(args, fromA)).rejects.toMatchObject(blocked);
    const fresh = context(await handleHook(x.home, "codex", submit(x.repo, "変更", "c1")));
    expect(fresh).not.toBe(aRef);
    git(x.repo, ["checkout", "-q", "main"]);
    await expect(svc.recall(args, fromA)).rejects.toMatchObject(blocked);
  }, 15_000);
  it("separates two simultaneous projects on a shared neutral server and expires lookups at 10 minutes", async () => {
    const x = await fixture();
    const b = x.project("b");
    await bind("bind", b, { ...x.config, project: "b" });
    x.write("A.md", "注文");
    x.write("B.md", "請求", "Projects/b/Notes");
    const service = x.service(x.root);
    const t = 123;
    const [aPage, bPage] = await Promise.all(
      [x.repo, b].map((workspace_path) => service.recall({ workspace_path }, {}, t)),
    );
    expect(aPage.context).not.toBe(bPage.context);
    expect(aPage.items.map((x) => x.title)).toEqual(["A"]);
    expect(bPage.items.map((x) => x.title)).toEqual(["B"]);
    await expect(
      service.read({ context: aPage.context, id: bPage.items[0].id }, {}, t),
    ).rejects.toMatchObject({ status: "not_available" });
    await expect(service.recall({}, {}, t)).rejects.toMatchObject(blocked);
    await expect(
      service.recall({ context: aPage.context, workspace_path: b }, {}, t),
    ).rejects.toMatchObject(blocked);
    const args = { context: aPage.context };
    expect((await service.recall(args, {}, t + queryLifetime - 1)).context).toBe(aPage.context);
    await expect(service.recall(args, {}, t + queryLifetime)).rejects.toMatchObject(blocked);
  });
  it("expires Hook handles at 24 hours without extending them on reads", async () => {
    const x = await fixture();
    const t = 100_000;
    const ref = context(await handleHook(x.home, "claude-code", start(x.repo), t));
    const svc = x.service(x.root, "claude-code", { claudeProject: x.repo, claudeSession: "one" });
    expect((await svc.recall({}, {}, t + hookLifetime - 1)).context).toBe(ref);
    await expect(
      svc.recall({ context: ref, workspace_path: x.repo }, {}, t + hookLifetime),
    ).rejects.toMatchObject(blocked);
  });
  it("prevents the first Antigravity workspace from silently winning", async () => {
    const x = await fixture();
    const b = x.project("b");
    await bind("bind", b, { ...x.config, project: "b" });
    x.write("A.md", "注文");
    x.write("B.md", "請求", "Projects/b/Notes");
    const meta = { "antigravity.google/conversation_id": "one" };
    const svc = x.service(b, "antigravity");
    const ref = context(await handleHook(x.home, "antigravity", ag(b, "最初", 0)));
    const amb = { ...ag(x.repo, "次", 0), workspacePaths: [x.repo, b] };
    expect(await handleHook(x.home, "antigravity", amb)).toBe("");
    await expect(svc.recall({}, meta)).rejects.toMatchObject(blocked);
    await expect(svc.recall({ context: ref }, meta)).rejects.toMatchObject(blocked);
    const selectedA = await svc.recall({ workspace_path: x.repo }, meta);
    expect(selectedA.items.map((x) => x.title)).toEqual(["A"]);
    expect(
      (await svc.recall({ context: selectedA.context }, meta)).items.map((x) => x.title),
    ).toEqual(["A"]);
    const page = await svc.recall({ workspace_path: b }, meta);
    expect(page.items.map((x) => x.title)).toEqual(["B"]);
    expect((await svc.recall({ context: page.context }, meta)).items[0].title).toBe("B");
    await expect(
      svc.recall({ context: page.context }, { "antigravity.google/conversation_id": "two" }),
    ).rejects.toMatchObject(blocked);
  });
});
