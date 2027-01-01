import { existsSync, readFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installationDir } from "../src/cli/profiles.js";
import { wizard, type Selection, type Target } from "../src/cli/wizard.js";
import { settings } from "../src/state/config.js";
import { slash } from "../src/scope/path.js";
import { dist, workspace } from "./fixture.js";

function lab() {
  const x = workspace(),
    program = join(x.root, "Apps & tools", "Memory Sidecar"),
    profile = join(x.root, "user profile");
  const target: Target = {
    profile,
    home: x.home,
    sourceDist: dist,
    program,
    executable: join(program, "runtime", "node.exe"),
    deploy() {
      mkdirSync(program, { recursive: true });
    },
  };
  const select: Selection = { folder: x.project("My Project"), clients: ["codex"] };
  function preview(input = select) {
    return wizard(input, target);
  }
  async function apply(input = select) {
    const p = await preview(input);
    return wizard({ ...input, confirm: p.stamp }, target);
  }
  return { ...x, target, select, preview, apply, program, profile };
}
const read = (p: string) => readFileSync(p, "utf8");
describe("Windows setup — same CLI rules, no typing required", () => {
  it("normalizes Windows aliases without letting an existing directory link redirect an installation", () => {
    const x = lab();
    const real = join(x.root, "Existing Folder");
    mkdirSync(real);
    const link = join(x.root, "junction");
    symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
    expect(() => installationDir(join(link, "fresh"))).toThrow(/リンク/);
    if (process.platform === "win32")
      expect(installationDir(join(x.root, "EXISTING FOLDER", "fresh"))).toBe(
        slash(join(real, "fresh")),
      );
  });
  it("previews all three clients without creating storage; installs stable paths with read-only access", async () => {
    const x = lab();
    const input: Selection = {
      ...x.select,
      clients: ["codex", "claude-code", "antigravity"],
      obsidian: true,
    };
    const p = await x.preview(input);
    expect(p).toMatchObject({
      status: "preview",
      name: "my-project",
      current: false,
      preset: true,
    });
    expect(p.files.length).toBe(22);
    for (const dir of [x.home, p.vault, x.program, x.profile]) expect(existsSync(dir)).toBe(false);
    expect((await x.apply(input)).status).toBe("applied");
    expect(JSON.parse(read(join(p.vault, ".obsidian/app.json")))).toEqual({
      newFileLocation: "folder",
      newFileFolderPath: "Projects/my-project/Notes",
    });
    for (const file of [".codex/config.toml", ".claude.json", ".gemini/config/mcp_config.json"]) {
      const text = read(join(x.profile, file));
      expect(text).toContain(slash(x.target.executable));
      expect(text).toContain("--read-only");
      expect(text).not.toContain(slash(dist));
    }
    expect(read(join(x.profile, ".codex/hooks.json"))).toContain(
      slash(join(x.program, "dist", "hook.js")),
    );
    const original = read(join(x.home, "config.json"));
    expect((await x.apply(input)).status).toBe("unchanged");
    expect(read(join(x.home, "config.json"))).toBe(original);
  });
  it("adds clients without revoking existing bindings, write access, Obsidian preferences or notes", async () => {
    const x = lab();
    const first = await x.apply({ ...x.select, write: true, vault: x.vault });
    const note = join(first.notes, "試験.md");
    writeFileSync(note, "人が書いたこと");
    const app = join(x.vault, ".obsidian/app.json");
    mkdirSync(join(x.vault, ".obsidian"));
    writeFileSync(app, '{"theme":"old"}');
    const f = join(x.profile, ".codex/config.toml");
    const before = read(f);
    expect(before).not.toContain("--read-only");
    const again = await x.apply({ ...x.select, obsidian: true, clients: ["codex", "claude-code"] });
    expect(again.project.allowed_clients).toEqual(["codex", "claude-code"]);
    expect(again.products[0]).toContain("読み書き");
    expect(read(f)).toBe(before);
    expect(read(app)).toBe('{"theme":"old"}');
    expect(read(note)).toBe("人が書いたこと");
    expect(again.vault).toBe(slash(x.vault));
    expect(read(join(x.profile, ".claude.json"))).toContain("--read-only");
  });
  it("generates a valid unique name for Japanese folders and repeated clone names", async () => {
    const x = lab();
    await x.apply();
    const jp = await x.apply({ ...x.select, folder: x.project("日本語の案件") });
    expect(jp.name).toMatch(/^project-[0-9a-f]{8}$/);
    const other = await x.apply({ ...x.select, folder: x.project("second/My Project") });
    expect(other.name).toMatch(/^my-project-[0-9a-f]{8}$/);
    expect(settings(x.home).config.projects).toHaveLength(3);
  });
  it("does not keep any settings under a temporary extraction directory or write them to the selected repository", async () => {
    const x = lab();
    for (const path of [x.home, x.program, x.profile, join(x.profile, ".codex")]) {
      await expect(wizard(x.select, { ...x.target, staging: path })).rejects.toThrow(/展開先/);
    }
    await expect(x.preview({ ...x.select, vault: join(x.profile, ".codex") })).rejects.toThrow(
      /製品設定/,
    );
    await expect(
      x.preview({ ...x.select, folder: x.project("user profile/.codex") }),
    ).rejects.toThrow(/製品設定/);
    expect(existsSync(join(x.profile, ".codex/hooks.json"))).toBe(false);
    expect(existsSync(x.home)).toBe(false);
  });
  it("rejects an altered plan, changed profile or conflicting skill before deploying anything", async () => {
    const x = lab();
    const p = await x.preview();
    await expect(wizard({ ...x.select, write: true, confirm: p.stamp }, x.target)).rejects.toThrow(
      /確認後/,
    );
    mkdirSync(join(x.profile, ".codex"), { recursive: true });
    writeFileSync(join(x.profile, ".codex/config.toml"), "# human\n");
    await expect(wizard({ ...x.select, confirm: p.stamp }, x.target)).rejects.toThrow(/確認後/);
    const skill = join(x.profile, ".codex/skills/memory-plan");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "local skill");
    await expect(x.preview()).rejects.toMatchObject({ status: "conflict" });
    expect(read(join(skill, "SKILL.md"))).toBe("local skill");
    for (const d of [x.home, x.program, p.vault]) expect(existsSync(d)).toBe(false);
  });
  it("refuses unregistered folders without Git, invalid names, non-empty or overlapping Vaults", async () => {
    const x = lab();
    for (const patch of [
      { clients: [] },
      { folder: x.root },
      { vault: x.program },
      { vault: x.root },
      { vault: x.select.folder },
      { name: "A/B" },
    ])
      await expect(x.preview({ ...x.select, ...patch })).rejects.toThrow();
    mkdirSync(x.vault);
    writeFileSync(join(x.vault, "old.md"), "do not overwrite");
    await expect(x.apply({ ...x.select, vault: x.vault })).rejects.toThrow(/空/);
    expect(read(join(x.vault, "old.md"))).toBe("do not overwrite");
    expect(existsSync(x.home)).toBe(false);
  });
});
