import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensure } from "../core/protocol.js";
import { type Config } from "../state/config.js";
import { directory, slash } from "../scope/path.js";
import { git } from "./run.js";

export const identity = { "user.name": "Memory Sidecar", "user.email": "memory-sidecar@localhost" };
// Match DB files, never a Markdown filename such as app.sqlite.md. Only
// upgrade the exact, previously generated list. Keep user exclusions intact.
const oldExcludes = [
  ".obsidian/",
  ".trash/",
  ".*",
  "/Projects/*/Index.md",
  "Handoffs/",
  "*.tmp",
  "*.lock",
  "*.sqlite*",
  "*.db",
  "",
].join("\n");
export const vaultExcludes = oldExcludes
  .replace("Handoffs/", "/Projects/*/Handoffs/")
  .replace("*.sqlite*", "*.sqlite\n*.sqlite-wal\n*.sqlite-shm\n*.sqlite3");

export function isolatedFlags(config: Config) {
  return [
    "-c",
    "core.hooksPath=" + slash(join(config.git_dir, "disabled-hooks")),
    "-c",
    "commit.gpgSign=false",
    "-c",
    "core.autocrlf=false",
    "--literal-pathspecs",
  ];
}
export function vaultArgs(config: Config) {
  return [
    ...isolatedFlags(config),
    "--git-dir=" + config.git_dir,
    "--work-tree=" + config.vault_path,
  ];
}
export function vaultGit(config: Config, args: string[], opts?: Parameters<typeof git>[2]) {
  return git(config.vault_path, [...vaultArgs(config), ...args], opts);
}
export function checkVault(home: string, c: Config) {
  ensure(
    directory(c.git_dir) === slash(join(home, "vault.git")) &&
      directory(c.vault_path) === c.vault_path &&
      existsSync(join(c.git_dir, "HEAD")) &&
      !existsSync(join(c.vault_path, ".git")) &&
      !existsSync(join(c.git_dir, "disabled-hooks")),
    "専用の分離 Git を確認してください。",
  );
}
// Also upgrades an empty read-only checkpoint installation, on explicit setup
// or the first authorized change. No identity is written in a source project.
export function initializeHistory(home: string, c: Config) {
  checkVault(home, c);
  const exclude = join(c.git_dir, "info", "exclude");
  if (readFileSync(exclude, "utf8") === oldExcludes) writeFileSync(exclude, vaultExcludes);
  const local = vaultGit(c, ["config", "--local", "--list"]).split(/\r?\n/);
  for (const [name, value] of Object.entries(identity)) {
    if (!local.includes(name + "=" + value))
      vaultGit(c, ["config", "--local", "--replace-all", name, value]);
  }
  if (!vaultGit(c, ["rev-parse", "--verify", "HEAD"], { optional: true })) {
    ensure(!vaultGit(c, ["ls-files", "-z"]), "空ではない索引を確認してください。");
    vaultGit(c, ["commit", "--quiet", "--allow-empty", "-m", "init: empty memory vault"]);
  }
}
