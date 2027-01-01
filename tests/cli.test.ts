import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, bind, doctor } from "../src/cli/admin.js";
import { settings } from "../src/state/config.js";
import { directory } from "../src/scope/path.js";
import { git, inspect } from "../src/git/run.js";
import { handleHook } from "../src/hook/handle.js";
import { context, dist, fixture, start, workspace } from "./fixture.js";

describe("empty install and scope registration", () => {
  it("previews, installs and reuses an empty store without writing client or project files", () => {
    const x = workspace(),
      repo = x.project();
    expect(x.cli("doctor")).toMatchObject({ code: 1, info: { status: "not_installed" } });
    const params = ["setup", "--vault", x.vault];
    const preview = x.cli(...params);
    expect(preview).toMatchObject({
      code: 0,
      info: { status: "preview", personal_settings: "preview_only" },
    });
    expect(existsSync(x.home) || existsSync(x.vault)).toBe(false);
    expect(x.cli(...params, "--yes").info.status).toBe("applied");
    expect(preview.info).toMatchObject({
      access: "read",
      permissions: {
        read: ["memory_recall", "memory_search", "memory_read"],
        write: [],
        automatic_approval: false,
      },
    });
    const defs = preview.info.registrations;
    for (const client of ["codex", "claude-code", "antigravity"]) {
      expect(defs[client].mcp.args.at(-1)).toBe("--read-only");
    }
    const cmd = defs.codex.hooks.hooks.SessionStart[0].hooks[0].command;
    if (process.platform === "win32") expect(cmd.startsWith("& '")).toBe(true);
    expect(cmd).toContain("/dist/hook.js");
    expect(Object.keys(defs["claude-code"].hooks.hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreCompact",
    ]);
    expect(Object.keys(defs.antigravity.hooks["memory-sidecar"])).toEqual([
      "SessionStart",
      "PreInvocation",
    ]);
    expect(defs.codex.mcp.args[0]).toContain("/dist/mcp.js");
    expect(x.cli("setup", "--yes").info.status).toBe("unchanged");
    expect(x.cli("doctor").info.registration).toBe("unbound");
    const args = ["bind", repo, "--project", "kite", "--clients", "codex,claude-code"];
    expect(x.cli(...args).info.status).toBe("preview");
    expect(readdirSync(join(x.vault, "Projects"))).toEqual([]);
    expect(x.cli(...args, "--yes").info).toMatchObject({
      status: "applied",
      project: { id: "kite", default_branch: "main", shared_read: false, shared_write: false },
    });
    expect(x.cli(...args, "--yes").info.status).toBe("unchanged");
    expect(x.cli("bind", repo, "--project", "../outside", "--yes").code).toBe(2);
    expect(x.cli("bind", repo, "--shared-write", "--yes").code).toBe(2);
    expect(x.cli("bind", repo, "--unknown").code).toBe(2);
    const info = x.cli("doctor").info;
    expect(info).toMatchObject({
      history: "separate",
      status: "ok",
      clients: [
        { status: "configured_only" },
        { status: "configured_only" },
        { status: "unbound" },
      ],
    });
    expect(info.projects).toHaveLength(1);
    expect(readdirSync(repo)).toEqual([".git"]);
    expect(git(repo, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
    expect(readdirSync(x.vault).sort()).toEqual(["Projects", "Shared"]);
    expect(readdirSync(join(x.vault, "Projects", "kite")).sort()).toEqual([
      "Archive",
      "Changes",
      "Handoffs",
      "Notes",
    ]);
    expect(x.snapshot()).toEqual([]);
    expect(existsSync(join(x.vault, ".git"))).toBe(false);
    const argsGit = ["--git-dir=" + join(x.home, "vault.git"), "--work-tree=" + x.vault];
    for (const name of [
      ".obsidian/app.json",
      ".trash/old.md",
      "Projects/kite/Handoffs/next.md",
      "local.db",
    ]) {
      expect(git(x.home, [...argsGit, "check-ignore", "--", name])).toBe(name);
    }
    expect(git(x.home, [...argsGit, "rev-list", "--count", "HEAD"])).toBe("1");
    expect(git(x.home, [...argsGit, "ls-tree", "-r", "HEAD"])).toBe("");
    expect(git(x.home, [...argsGit, "config", "--local", "user.name"])).toBe("Memory Sidecar");
    expect(git(x.home, [...argsGit, "config", "--local", "user.email"])).toBe(
      "memory-sidecar@localhost",
    );
    expect(git(repo, ["config", "--local", "user.email"], { optional: true })).toBe("");
  }, 20_000);
  it("refuses an occupied vault, overlap or an untrusted existing configuration", async () => {
    const x = workspace(),
      opts = { home: x.home, vault: x.vault, yes: true };
    const file = x.write("human.md", "大切な原本");
    await expect(setup(opts, dist)).rejects.toMatchObject({ status: "rejected" });
    await expect(setup({ ...opts, vault: join(x.home, "sub") }, dist)).rejects.toMatchObject({
      status: "rejected",
    });
    await expect(setup({ ...opts, vault: join(x.project(), "store") }, dist)).rejects.toMatchObject(
      { status: "rejected" },
    );
    mkdirSync(x.home);
    writeFileSync(join(x.home, "config.json"), "{}");
    await expect(setup(opts, dist)).rejects.toMatchObject({ status: "unavailable" });
    expect(readFileSync(file, "utf8")).toBe("大切な原本");
    expect(readFileSync(join(x.home, "config.json"), "utf8")).toBe("{}");
  });
  it("recognizes linked worktrees by common directory and rejects a clone and nested repository", async () => {
    const x = await fixture();
    const other = join(x.root, "他の worktree");
    git(x.repo, ["worktree", "add", "--quiet", "-b", "other", other]);
    const loc = inspect(other);
    expect(loc.common).toBe(inspect(x.repo).common);
    expect(loc.gitDir).not.toBe(loc.common);
    x.write("plain.md", "人が書いた");
    expect((await x.service(other).recall({})).items).toHaveLength(1);
    const clone = join(x.root, "clone");
    git(x.root, ["clone", "--quiet", "--no-local", x.repo, clone]);
    for (const cwd of [clone, x.project("案件 & (A)/nested")]) {
      await expect(x.service(cwd).recall({})).rejects.toMatchObject({ status: "scope_unbound" });
    }
    expect(settings(x.home).config.projects[0].git_common_dir).toBe(
      directory(join(x.repo, ".git")),
    );
  });
  it("keeps the selected remote-tracking default and handles detached checkouts", async () => {
    const x = await fixture();
    const ref = "refs/remotes/team/trunk";
    git(x.repo, ["update-ref", ref, "HEAD"]);
    git(x.repo, ["checkout", "-q", "--detach"]);
    expect(inspect(x.repo).ref).toBe("HEAD");
    expect(await bind("bind", x.repo, { ...x.config, "default-branch": ref })).toMatchObject({
      project: { default_branch: ref },
    });
    for (const value of ["refs/remotes/absent/main", "-x", "refs/heads/main", "HEAD", "main..x"]) {
      await expect(
        bind("bind", x.repo, { ...x.config, "default-branch": value }),
      ).rejects.toMatchObject({ status: "rejected" });
    }
  });
  it("keeps a retained project's notes out of a different repository using the same name", async () => {
    const x = await fixture();
    const other = x.project("different/kite");
    x.write("決定.md", "前のリポジトリ限定");
    await bind("unbind", x.repo, x.config);
    for (const opt of [{ home: x.home }, x.config]) {
      await expect(bind("bind", other, opt)).rejects.toThrow(/別のプロジェクト名/);
    }
    await expect(x.service(other).recall({})).rejects.toMatchObject({ status: "scope_unbound" });
    await bind("bind", other, { ...x.config, project: "other" });
    expect((await x.service(other).recall({})).items).toHaveLength(0);
    expect(await bind("bind", x.repo, x.config)).toMatchObject({ reuse: true });
    expect((await x.service(x.repo).recall({})).items).toHaveLength(1);
  });
  it("does not follow a replacement repository at the same path, before or after unbinding", async () => {
    const x = await fixture();
    x.write("前の案件.md", "別のクローンからは読めない");
    const old = join(x.root, "退避");
    renameSync(x.repo, old);
    const replacement = x.project();
    const reader = x.service(replacement);
    const check = async () => {
      await expect(reader.recall({})).rejects.toMatchObject({ status: "scope_unbound" });
      const hook = execFileSync(
        process.execPath,
        [join(dist, "hook.js"), "--client", "codex", "--home", x.home],
        {
          cwd: replacement,
          shell: false,
          windowsHide: true,
          input: JSON.stringify(start(replacement)),
          encoding: "utf8",
        },
      );
      expect(hook).toBe("");
      await expect(bind("bind", replacement, x.config)).rejects.toMatchObject({
        status: "rejected",
      });
    };
    await check();
    await bind("unbind", replacement, x.config);
    await check();
    await bind("bind", replacement, { ...x.config, project: "replacement" });
    expect((await reader.recall({})).items).toHaveLength(0);
  });
  it("unbind removes references and preserves notes and history even across rebind", async () => {
    const x = await fixture();
    x.write("無題.md", "本文");
    const original = x.snapshot(),
      svc = x.service(x.repo);
    const ref = context(await handleHook(x.home, "codex", start(x.repo)));
    const [item] = (await svc.recall({ context: ref })).items;
    await svc.read({ id: item.id, context: ref });
    expect(doctor(x.home)).toMatchObject({
      clients: [
        { status: "read_observed" },
        { status: "configured_only" },
        { status: "configured_only" },
      ],
    });
    expect((await bind("unbind", x.repo, { home: x.home })).status).toBe("preview");
    expect((await bind("unbind", x.repo, x.config)).status).toBe("applied");
    expect((await bind("unbind", x.repo, x.config)).status).toBe("unchanged");
    await expect(svc.recall({ context: ref })).rejects.toMatchObject({ status: "scope_unbound" });
    expect(readdirSync(join(x.home, "refs"))).toHaveLength(0);
    expect(readdirSync(join(x.home, "sessions"))).toHaveLength(0);
    expect(await bind("bind", x.repo, x.config)).toMatchObject({ reuse: true });
    await expect(svc.recall({ context: ref })).rejects.toMatchObject({ status: "scope_unbound" });
    expect(x.snapshot()).toEqual(original);
    expect(existsSync(join(x.home, "vault.git", "HEAD"))).toBe(true);
  });
});
