import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { it, describe, expect } from "vitest";
import { parse } from "jsonc-parser";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { clients } from "../src/core/protocol.js";
import { setup } from "../src/cli/admin.js";
import { profilePlan, skillNames } from "../src/cli/profiles.js";
import { handleHook } from "../src/hook/handle.js";
import { writing } from "./writing.js";
import { fixture, workspace, dist, start, md } from "./fixture.js";
const read = (path: string) => readFileSync(path, "utf8");
function put(root: string, path: string, text: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
describe("T01 — deliberate, local, repeatable setup", () => {
  it("sets a five-second timeout on every Sidecar hook for all three clients", () => {
    const x = workspace();
    const profile = join(x.root, "profile");
    profilePlan([...clients], profile, x.home, dist, "read").commit();
    for (const file of [".codex/hooks.json", ".claude/settings.json"]) {
      const { hooks } = parse(read(join(profile, file)));
      for (const event of ["SessionStart", "UserPromptSubmit", "PreCompact"]) {
        expect(hooks[event]).toMatchObject([{ hooks: [{ timeout: 5 }] }]);
      }
    }
    const ag = parse(read(join(profile, ".gemini/config/hooks.json")))["memory-sidecar"];
    for (const event of ["SessionStart", "PreInvocation"]) {
      expect(ag[event]).toMatchObject([{ timeout: 5 }]);
    }
  });
  it("preserves existing TOML, JSONC, comments, disabled choices, unrelated registrations and human permissions", async () => {
    const x = workspace(),
      profile = join(x.root, "隔離 ユーザー");
    const initial =
      '# settings\r\n[features]\r\nhooks = false # personal\r\n[mcp_servers.other]\r\ncommand="elsewhere"\r\n';
    const toml = put(profile, ".codex/config.toml", initial);
    const old = put(
      profile,
      ".codex/hooks.json",
      '{\n  // my handler\n  "hooks": {"SessionStart":[{"hooks":[{"type":"command","command":"existing"}]}]}\n}\n',
    );
    const claude = put(
      profile,
      ".claude/settings.json",
      '\uFEFF{\r\n// old comments\r\n"disableAllHooks": true, "permissions":{"deny":["Bash"]},\r\n}\r\n',
    );
    const global = put(
      profile,
      ".claude.json",
      '{"mcpServers":{"other":{"command":"foo"}},"note":"retain-me"}\n',
    );
    const ag = put(profile, ".gemini/config/hooks.json", '{"manual":{"SessionStart":[]}}\n');
    const opt = { home: x.home, vault: x.vault, profile, clients: clients.join(",") };
    expect((await setup(opt, dist)).status).toBe("preview");
    expect(existsSync(x.home)).toBe(false);
    expect(read(toml)).toBe(initial);
    const report = await setup({ ...opt, yes: true }, dist);
    expect(report).toMatchObject({
      status: "applied",
      access: "read",
      permissions: { automatic_approval: false, write: [] },
    });
    expect(read(toml).startsWith(initial)).toBe(true);
    expect(read(toml)).not.toContain("trusted_hash");
    expect(read(toml)).toContain("--read-only");
    expect(read(claude).startsWith("\uFEFF")).toBe(true);
    expect(read(claude)).toContain("// old comments");
    expect(parse(read(claude).slice(1))).toMatchObject({
      disableAllHooks: true,
      permissions: { deny: ["Bash"] },
    });
    expect(read(old)).toContain("// my handler");
    expect(parse(read(old)).hooks.SessionStart).toHaveLength(2);
    expect(parse(read(old)).hooks.SessionStart[0].hooks[0].command).toBe("existing");
    expect(parse(read(global))).toMatchObject({
      note: "retain-me",
      mcpServers: { other: { command: "foo" } },
    });
    expect(parse(read(ag))).toMatchObject({
      manual: { SessionStart: [] },
      "memory-sidecar": { PreInvocation: expect.any(Array) },
    });
    const fourth = join(profile, ".gemini/config/mcp_config.json");
    const list = [toml, old, claude, global, ag, fourth];
    const before = list.map(read);
    expect((await setup({ ...opt, yes: true }, dist)).status).toBe("unchanged");
    expect(list.map(read)).toEqual(before);
    for (const prefix of [".codex", ".claude", ".gemini/config"]) {
      const dir = join(profile, prefix, "skills");
      expect(readdirSync(dir).sort()).toEqual([...skillNames].sort());
      for (const name of skillNames)
        expect(read(join(dir, name, "SKILL.md"))).toEqual(
          read(join(dist, "..", "skills", name, "SKILL.md")),
        );
    }
    const active = { ...opt, yes: true, access: "write" };
    expect((await setup(active, dist)).status).toBe("applied");
    expect(read(toml).startsWith(initial)).toBe(true);
    expect(
      (getStaticTOMLValue(parseTOML(read(toml))) as { features: { hooks: boolean } }).features
        .hooks,
    ).toBe(false);
    expect(list.map(read).join(" ")).not.toContain("--read-only");
    expect((await setup(active, dist)).status).toBe("unchanged");
    expect((await setup({ ...opt, yes: true }, dist)).status).toBe("applied");
    expect(read(toml)).toContain("--read-only");
    expect(x.cli("doctor", "--profile", profile)).toMatchObject({
      code: 1,
      info: {
        clients: [{ status: "disabled" }, { status: "disabled" }, { status: "configured_only" }],
      },
    });
  }, 45000);
  it("does not shadow an existing personal skill in the alternate Codex directory", () => {
    const x = workspace();
    const profile = join(x.root, "profile");
    const existing = put(profile, ".agents/skills/memory-review/SKILL.md", "my review");
    expect(() => profilePlan(["codex"], profile, x.home, dist, "read")).toThrow(/同名/);
    expect(read(existing)).toBe("my review");
    expect(existsSync(join(profile, ".codex"))).toBe(false);
    expect(() => profilePlan(["claude-code"], profile, x.home, dist, "read")).not.toThrow();
  });
  it("touches only selected products and never auto-approves, rejects duplicate or ambiguous definitions", async () => {
    const x = await fixture(),
      profile = join(x.root, "profile");
    const selected = [
      "setup",
      "--profile",
      profile,
      "--clients",
      "claude-code",
      "--access",
      "write",
    ];
    expect(x.cli(...selected).info).toMatchObject({
      status: "preview",
      permissions: { write: ["memory_apply"] },
    });
    expect(existsSync(profile)).toBe(false);
    expect(x.cli(...selected, "--yes").info.status).toBe("applied");
    expect(readdirSync(profile).sort()).toEqual([".claude", ".claude.json"]);
    const file = join(profile, ".claude", "settings.json");
    expect(read(file)).not.toContain("permissions");
    const hooks = parse(read(file));
    hooks.hooks.SessionStart.push(hooks.hooks.SessionStart[0]);
    writeFileSync(file, JSON.stringify(hooks));
    const before = read(file);
    expect(x.cli(...selected, "--yes").info.status).toBe("conflict");
    expect(read(file)).toBe(before);
    expect(x.cli("doctor", "--profile", profile).info.clients[1].status).toBe("conflict");
    for (const text of ['{"hooks":{},"hooks":{}}', "{invalid"]) {
      writeFileSync(file, text);
      expect(x.cli(...selected, "--yes").info.status).toBe("rejected");
      expect(read(file)).toBe(text);
    }
  }, 40000);
  it("detects an intervening save, rolls back just its own files, never discloses config values", async () => {
    const x = await fixture(),
      profile = join(x.root, "sandbox");
    const file = put(profile, ".codex/config.toml", "# private option\n");
    const plan = profilePlan(["codex"], profile, x.home, dist, "read");
    writeFileSync(file, "# changed during setup\n");
    expect(() => plan.commit()).toThrow();
    expect(existsSync(join(profile, ".codex/hooks.json"))).toBe(false);
    expect(read(file)).toBe("# changed during setup\n");
    const other = '[mcp_servers.memory-sidecar]\ncommand="private option"\nargs=[]\n';
    writeFileSync(file, other);
    const output = x.cli("setup", "--profile", profile, "--clients", "codex", "--yes");
    expect(output.info.status).toBe("conflict");
    expect(JSON.stringify(output)).not.toContain("private option");
    expect(read(file)).toBe(other);
  });
});
describe("T12 — diagnostics", () => {
  it("reports registration separately from real observation, skipped notes, review, stale and conflict counts", async () => {
    const x = await writing();
    x.write("a.md", md("n_dup00001"));
    x.write("b.md", md("n_dup00001"));
    x.write("bad.md", "---\na: [\n---\n壊れた");
    x.write("secret.md", "ACCESS_TOKEN=" + "a".repeat(22));
    x.write(
      "c.md",
      md("n_cccccccc", { memory_topic: "公開", memory_status: "review" }, "# 公開\n未確認"),
    );
    x.write(
      "d.md",
      md("n_dddddddd", {
        memory_topic: "公開",
        memory_sources: ["missing.md"],
        memory_verified_blobs: ["missing.md@0123456789ab"],
      }),
    );
    const preview = x.cli("doctor", x.repo);
    expect(preview).toMatchObject({
      code: 1,
      info: {
        status: "attention",
        history_checks: { identity: true, head: true, isolated: true, pending: false },
        workspaces: [
          {
            status: "attention",
            baseline: "reachable",
            skipped: { invalid: 1, duplicate: 2, sensitive: 1 },
            duplicate_ids: 1,
            conflicts: 1,
            reviews: 1,
            freshness: { missing: 1 },
          },
        ],
      },
    });
    expect(preview.info.clients[0].hook_observed).toBe(false);
    await handleHook(x.home, "codex", start(x.repo));
    expect(x.cli("doctor").info.clients[0]).toMatchObject({
      hook_observed: true,
      tools_observed: [],
    });
    put(x.home, "pending.json", JSON.stringify({ scope: "Projects/kite" }));
    expect(x.cli("doctor")).toMatchObject({
      code: 1,
      info: { status: "recovery_required", history_checks: { pending: true } },
    });
  }, 30000);
});
