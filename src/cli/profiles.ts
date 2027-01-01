import { isUtf8 } from "node:buffer";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ensure, Fault, type Client } from "../core/protocol.js";
import { token } from "../core/text.js";
import { contains, localAbsolute, plannedDir, slash } from "../scope/path.js";
import { conflict, hookSettings, mcpJson, mcpToml } from "./merge-settings.js";
import { registrations } from "./registrations.js";

export const skillNames = [
  "memory-reflect",
  "memory-meditate",
  "memory-plan",
  "memory-review",
  "memory-handoff",
];
export const readTools = ["memory_recall", "memory_search", "memory_read"];
export const allTools = [...readTools, "memory_apply"];
type FilePlan = { path: string; before: string | null; after: string };
export type Access = "read" | "write";
// Windows can supply the same folder in DOS 8.3 and long forms. Resolve
// that spelling difference without accepting a symlink or a junction.
export function installationDir(path: string) {
  ensure(localAbsolute(path), "保存先は絶対パスで指定してください。");
  const canonical = plannedDir(path);
  if (canonical !== slash(resolve(path))) {
    for (let dir = resolve(path); dir !== dirname(dir); dir = dirname(dir))
      ensure(
        !lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink(),
        "保存先にリンクがあります。",
      );
  }
  return canonical;
}
function paths(profile: string, client: Client) {
  const root = plannedDir(profile);
  const personal = plannedDir(homedir()) === root;
  const codex = (personal && process.env.CODEX_HOME) || join(root, ".codex");
  const claudeHome = personal && process.env.CLAUDE_CONFIG_DIR;
  const claude = claudeHome || join(root, ".claude");
  const ag = join(root, ".gemini", "config");
  const dir = installationDir({ codex, "claude-code": claude, antigravity: ag }[client]);
  const hooks = join(dir, client === "claude-code" ? "settings.json" : "hooks.json");
  const mcp =
    client === "codex"
      ? join(dir, "config.toml")
      : client === "claude-code"
        ? join(claudeHome ? dir : root, ".claude.json")
        : join(dir, "mcp_config.json");
  // Both tested Codex CLIs discover skills in CODEX_HOME even with an
  // isolated Windows profile. Do not duplicate an existing user skill.
  const skills = join(dir, "skills");
  if (client === "codex") {
    for (const name of skillNames) {
      const alt = join(root, ".agents", "skills", name, "SKILL.md");
      if (lstatSync(alt, { throwIfNoEntry: false })) conflict();
    }
  }
  const files = skillNames.map((name) => join(skills, name, "SKILL.md"));
  for (const f of [hooks, mcp, ...files]) {
    const parent = plannedDir(dirname(f));
    ensure(
      contains(root, parent) && parent === slash(resolve(dirname(f))),
      "指定したプロファイル外の設定やリンクは変更できません。",
    );
  }
  return { hooks, mcp, files };
}
function read(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return null;
  ensure(
    st.isFile() && !st.isSymbolicLink() && st.nlink === 1,
    "設定ファイルの実パスを確認してください。",
  );
  const raw = readFileSync(path);
  ensure(isUtf8(raw), "設定ファイルの文字コードを確認してください。");
  return raw.toString("utf8");
}
function content(path: string, toml = false) {
  const before = read(path);
  const bom = before?.startsWith("\uFEFF") ? "\uFEFF" : "";
  return { before, bom, source: before !== null ? before.slice(bom.length) : toml ? "" : "{\n}\n" };
}
function write(path: string, after: string | null, before: string | null) {
  if (read(path) !== before)
    throw new Fault("changed", "設定が更新されました。内容を再確認してください。");
  if (after === null) {
    rmSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  ensure(
    plannedDir(dirname(path)) === slash(resolve(dirname(path))),
    "設定の保存先が変化しました。",
  );
  const temp = path + "." + token() + ".tmp";
  try {
    writeFileSync(temp, after, { mode: 0o600, flag: "wx" });
    if (read(path) !== before) throw new Fault("changed", "設定が更新されました。");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
// The Windows wizard previews from a temporary package, then registers the stable paths.
interface InstallTarget {
  executable: string;
  dist: string;
  keepAccess: boolean;
}
function plan(
  client: Client,
  profile: string,
  home: string,
  dist: string,
  access: Access,
  install?: InstallTarget,
) {
  const files: FilePlan[] = [];
  const target = paths(profile, client);
  const def = registrations(home, install?.dist ?? dist, access, install?.executable)[client];
  const hooks = content(target.hooks),
    server = content(target.mcp, client === "codex");
  const h = hookSettings(hooks.source, client, def);
  const m =
    client === "codex" ? mcpToml(server.source, def.mcp) : mcpJson(server.source, client, def.mcp);
  function queue(path: string, before: string | null, after: string) {
    if (before !== after) files.push({ path, before, after });
  }
  queue(target.hooks, hooks.before, hooks.bom + h.text);
  if (!install?.keepAccess || !m.present) queue(target.mcp, server.before, server.bom + m.text);
  let skills = 0;
  for (const [i, path] of target.files.entries()) {
    const source = read(join(dist, "..", "skills", skillNames[i], "SKILL.md"));
    ensure(source, "共通スキルが見つかりません。配布物を確認してください。");
    const before = read(path);
    if (before !== null) {
      if (source.replaceAll("\r\n", "\n") !== before.replaceAll("\r\n", "\n")) conflict();
      skills++;
    } else queue(path, null, source);
  }
  const disabled = !!(h.disabled || m.disabled || ("hooksDisabled" in m && m.hooksDisabled));
  return {
    files,
    report: {
      client,
      hooks: target.hooks,
      mcp: target.mcp,
      skills_dir: dirname(dirname(target.files[0])),
      registered_hooks: h.present,
      expected_hooks: h.expected,
      registered_mcp: m.present,
      skills,
      tools: m.present ? (m.readOnly ? readTools : allTools) : [],
      disabled,
      trust: client === "codex" ? "requires_review" : "unconfirmed",
      changes: files.map((f) => f.path),
    },
  };
}
export function profilePlan(
  selected: Client[],
  profile: string,
  home: string,
  dist: string,
  access: Access,
  install?: InstallTarget,
) {
  const plans = selected.map((client) => plan(client, profile, home, dist, access, install));
  const files = plans.flatMap((p) => p.files);
  return {
    summary: plans.map((p) => p.report),
    changed: !!files.length,
    commit() {
      const applied: FilePlan[] = [];
      try {
        for (const f of files) {
          write(f.path, f.after, f.before);
          applied.push(f);
        }
      } catch (error) {
        let failed = false;
        for (const f of applied.reverse()) {
          try {
            write(f.path, f.before, f.after);
          } catch {
            failed = true;
          }
        }
        if (failed)
          throw new Fault(
            "recovery_required",
            "設定の併合中に外部編集がありました。個人設定を確認してください。",
          );
        throw error;
      }
    },
  };
}
export function profileStatus(client: Client, profile: string, home: string, dist: string) {
  try {
    const data = plan(client, profile, home, dist, "read").report;
    const status = data.disabled
      ? "disabled"
      : !data.registered_hooks && !data.registered_mcp && !data.skills
        ? "not_installed"
        : data.registered_hooks !== data.expected_hooks ||
            !data.registered_mcp ||
            data.skills !== skillNames.length
          ? "incomplete"
          : client === "codex"
            ? "trust_unconfirmed"
            : "configured_only";
    return { ...data, status, changes: undefined };
  } catch (error) {
    return {
      client,
      status: error instanceof Fault && error.status === "conflict" ? "conflict" : "unavailable",
    };
  }
}
