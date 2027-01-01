import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync, statSync } from "node:fs";
import { type Client, isClient, record, unavailable } from "../core/protocol.js";
import { hash } from "../core/text.js";
import { directory, localAbsolute, overlaps, slash } from "../scope/path.js";

export interface Project {
  id: string;
  git_common_dir: string;
  git_identity?: string;
  default_branch: string;
  allowed_clients: Client[];
  shared_read: boolean;
  shared_write: boolean;
}
export interface Config {
  vault_path: string;
  git_dir: string;
  projects: Project[];
}
export interface Settings {
  home: string;
  config: Config;
  epoch: string;
}
export function stateHome(input?: string) {
  const base =
    process.env.LOCALAPPDATA || process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return slash(resolve(input || process.env.MEMORY_SIDECAR_HOME || join(base, "MemorySidecar")));
}
export function validId(id: string) {
  return (
    /^[a-z0-9][a-z0-9-]{0,47}$/.test(id) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)
  );
}
export function validBranch(value: string) {
  const ref = value.startsWith("refs/remotes/") ? value.slice(13) : value;
  return (
    (value.startsWith("refs/remotes/") ? ref.includes("/") : !value.startsWith("refs/")) &&
    !!ref &&
    ref !== "HEAD" &&
    ref !== "@" &&
    !ref.startsWith("-") &&
    !ref.endsWith(".") &&
    !/[\p{Cc} ~^:?*[\\]|\.\.|@\{/u.test(ref) &&
    ref.split("/").every((p) => p !== "" && !p.startsWith(".") && !p.endsWith(".lock"))
  );
}
export function fullRef(branch: string) {
  return branch.startsWith("refs/remotes/") ? branch : "refs/heads/" + branch;
}
// The same filesystem path can later hold an unrelated clone. Worktrees
// share the identity of their common .git directory, across branch changes.
export function projectIdentity(common: string, known?: string) {
  const stat = statSync(common, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory() || !stat.ino) return;
  // Some Unix filesystems return ctime instead of a creation timestamp.
  // Keep the chosen identity stable as Git updates the directory metadata.
  const key = (birth: bigint) => hash([common, stat.dev, stat.ino, birth].join("\0"));
  if (process.platform !== "win32" && (stat.birthtimeNs === stat.ctimeNs || known === key(0n)))
    return key(0n);
  return key(stat.birthtimeNs);
}
const storedPath = (value: unknown): value is string =>
  typeof value === "string" && localAbsolute(value) && slash(resolve(value)) === value;
export function validate(config: unknown): asserts config is Config {
  if (
    !record(config) ||
    Object.keys(config).length !== 3 ||
    !storedPath(config.vault_path) ||
    !storedPath(config.git_dir) ||
    overlaps(config.vault_path, config.git_dir) ||
    !Array.isArray(config.projects)
  )
    unavailable();
  const dirs = new Set<string>(),
    ids = new Set<string>();
  for (const row of config.projects) {
    if (
      !record(row) ||
      Object.keys(row).length !== (row.git_identity === undefined ? 6 : 7) ||
      (row.git_identity !== undefined &&
        (typeof row.git_identity !== "string" || !/^[a-f0-9]{64}$/.test(row.git_identity))) ||
      typeof row.id !== "string" ||
      !validId(row.id) ||
      !storedPath(row.git_common_dir) ||
      typeof row.default_branch !== "string" ||
      !validBranch(row.default_branch) ||
      !Array.isArray(row.allowed_clients) ||
      !row.allowed_clients.every(isClient) ||
      new Set(row.allowed_clients).size !== row.allowed_clients.length ||
      typeof row.shared_read !== "boolean" ||
      typeof row.shared_write !== "boolean" ||
      (row.shared_write && !row.shared_read) ||
      ids.has(row.id) ||
      dirs.has(row.git_common_dir)
    )
      unavailable();
    ids.add(row.id);
    dirs.add(row.git_common_dir);
  }
}
export function settings(dir: string): Settings {
  try {
    const home = directory(dir);
    const file = join(home, "config.json");
    const raw = readFileSync(file, "utf8");
    const stat = statSync(file, { bigint: true });
    const config: unknown = JSON.parse(raw);
    validate(config);
    if (overlaps(config.vault_path, home)) unavailable();
    // Rebinding the very same project must not restore a pre-unbind reference.
    return { home, config, epoch: hash(raw + "|" + stat.ino + "|" + stat.mtimeNs) };
  } catch {
    return unavailable();
  }
}
