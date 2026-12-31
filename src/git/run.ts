import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { devNull } from "node:os";
import { Fault, unbound } from "../core/protocol.js";
import { directory, nearestTree, real } from "../scope/path.js";

let executable: string | undefined;
function gitPath() {
  if (executable) return executable;
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, name);
    if (existsSync(path)) return (executable = real(path));
  }
  throw new Fault("unavailable", "Git が見つかりません。");
}

export function git(
  cwd: string,
  args: string[],
  options: { optional?: boolean; timeout?: number } = {},
) {
  // Do not let an inherited GIT_DIR, index or per-command config override cwd.
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(name)) env[name] = value;
  }
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  });
  const result = spawnSync(gitPath(), ["-c", "core.quotepath=false", "-C", cwd, ...args], {
    cwd,
    env,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: options.timeout ?? 4000,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024,
  });
  if (result.error) throw new Fault("unavailable", "Git を実行できません。");
  if (result.status !== 0) {
    if (options.optional) return "";
    throw new Fault("unavailable", "Git の処理が完了しませんでした。");
  }
  return result.stdout.replace(/\r?\n$/, "");
}

export interface Location {
  common: string;
  tree: string;
  gitDir: string;
  commit: string;
  ref: string;
}

export function inspect(path: string): Location {
  const cwd = directory(path);
  const nearest = nearestTree(cwd);
  if (!nearest) unbound();
  const lines = git(
    cwd,
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--show-toplevel",
      "--absolute-git-dir",
      "HEAD",
      "--symbolic-full-name",
      "HEAD",
    ],
    { optional: true, timeout: 1200 },
  ).split(/\r?\n/);
  if (
    lines.length !== 5 ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(lines[3]) ||
    !(lines[4] === "HEAD" || lines[4].startsWith("refs/heads/"))
  )
    unbound();
  const [common, tree, gitDir] = lines.slice(0, 3).map(directory);
  if (tree !== nearest) unbound();
  return { common, tree, gitDir, commit: lines[3], ref: lines[4] };
}

export function headLabel(where: Location) {
  return where.ref === "HEAD" ? where.commit : "ref: " + where.ref;
}
export function sameHead(where: Location) {
  try {
    return readFileSync(join(where.gitDir, "HEAD"), "utf8").trim() === headLabel(where);
  } catch {
    return false;
  }
}
