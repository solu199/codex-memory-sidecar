import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { clients, ensure, Fault, isClient, type Client } from "../core/protocol.js";
import { initializeHistory, vaultArgs as gitArgs, vaultExcludes } from "../git/vault.js";
import { git, inspect } from "../git/run.js";
import {
  directory,
  nearestTree,
  overlaps,
  plannedDir,
  plainDirectory,
  slash,
} from "../scope/path.js";
import {
  fullRef,
  projectIdentity,
  settings,
  validBranch,
  validId,
  validate,
  type Config,
  type Settings,
  type Project,
} from "../state/config.js";
import { exclusive, readOptional, writeJson } from "../state/files.js";
import { expireSessions, getSession } from "../state/session.js";
import { profilePlan, readTools } from "./profiles.js";
import { registrations } from "./registrations.js";

export interface Options {
  home: string;
  yes?: boolean;
  vault?: string;
  project?: string;
  clients?: string;
  profile?: string;
  access?: string;
  "default-branch"?: string;
  "shared-read"?: boolean;
  "shared-write"?: boolean;
}
const configFile = (home: string) => join(home, "config.json");
function prepareScope(config: Config, scope: string, project: boolean) {
  const root = config.vault_path;
  const parts = scope.split("/");
  for (const part of ["Notes", "Archive", "Changes", ...(project ? ["Handoffs"] : [])]) {
    const dest = join(root, scope, part);
    ensure(plannedDir(dest) === slash(dest), "保存先のリンクを確認してください。");
    mkdirSync(dest, { recursive: true });
    ensure(plainDirectory(root, ...parts, part), "ノート用フォルダを確認してください。");
  }
}
function requireStorage(s: Settings) {
  const { vault_path: v, git_dir: g } = s.config;
  ensure(
    directory(v) === v && directory(g) === g && existsSync(join(g, "HEAD")),
    "Vault と分離 Git を確認してください。",
  );
  ensure(!existsSync(join(v, ".git")), "Vault 内に Git 管理領域があります。");
}
function sameConfig(s: Settings) {
  if (settings(s.home).epoch !== s.epoch)
    throw new Fault("changed", "登録が更新されました。再確認してください。");
}
function emptyDir(p: string) {
  return !lstatSync(p, { throwIfNoEntry: false }) || readdirSync(p).length === 0;
}
export async function setup(opt: Options, dist: string) {
  if (!opt.profile) {
    ensure(
      opt.clients === undefined && opt.access === undefined,
      "製品を指定する場合は --profile と --clients が必要です。",
    );
    return initialize(opt, dist);
  }
  const selected = selectedClients(opt.clients);
  ensure(
    opt.clients !== undefined && selected.length > 0,
    "導入する製品を --clients で指定してください。",
  );
  const access = opt.access ?? "read";
  ensure(access === "read" || access === "write", "--access は read または write です。");
  const home = plannedDir(opt.home);
  const proposed = profilePlan(selected, opt.profile, home, dist, access);
  const storage = await initialize(opt, dist, access);
  if (opt.yes && proposed.changed)
    await exclusive(join(home, "settings.lock"), () => proposed.commit());
  const registrations = Object.fromEntries(
    selected.map((client) => [client, storage.registrations[client]]),
  );
  return {
    ...storage,
    registrations,
    status: !opt.yes
      ? "preview"
      : proposed.changed || storage.status === "applied"
        ? "applied"
        : "unchanged",
    personal_settings: opt.yes ? "selected_clients" : "preview_only",
    profiles: proposed.summary,
    next: "製品で Hook のコマンドと信頼状態を確認し、読取と変更の許可を個別に選んでください。",
  };
}
async function initialize(opt: Options, dist: string, access: "read" | "write" = "read") {
  const home = plannedDir(opt.home);
  const current = existsSync(configFile(home)) ? settings(home) : undefined;
  const vault = opt.vault ? plannedDir(opt.vault) : current?.config.vault_path;
  ensure(vault, "新規導入には --vault <空の専用ディレクトリ> を指定してください。");
  ensure(
    !overlaps(home, vault) && !nearestTree(home) && !nearestTree(vault),
    "設定・Vault は互いに別で、Git 作業ツリー外に置いてください。",
  );
  const initial: Config = {
    vault_path: vault,
    git_dir: slash(join(home, "vault.git")),
    projects: [],
  };
  const config = current?.config ?? initial;
  validate(config);
  const definitions = registrations(home, dist, access);
  const details = {
    home,
    vault,
    git_dir: config.git_dir,
    registrations: definitions,
    access,
    permissions: {
      read: readTools,
      write: access === "write" ? ["memory_apply"] : [],
      automatic_approval: false,
    },
    personal_settings: "preview_only",
  };
  if (current) {
    ensure(vault === config.vault_path, "別の Vault が設定済みです。");
    requireStorage(current);
    if (opt.yes) await exclusive(join(home, "write.lock"), () => initializeHistory(home, config));
    return { status: "unchanged", ...details };
  }
  ensure(
    emptyDir(vault) && emptyDir(config.git_dir),
    "空の専用 Vault と未使用の履歴ディレクトリが必要です。",
  );
  if (!opt.yes) return { status: "preview", ...details };
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return exclusive(join(home, "settings.lock"), () => {
    ensure(
      !existsSync(configFile(home)) && emptyDir(vault) && emptyDir(config.git_dir),
      "保存先が更新されました。",
    );
    mkdirSync(vault, { recursive: true });
    git(home, ["init", "--quiet", "--bare", "--initial-branch=main", config.git_dir]);
    git(home, [...gitArgs(config), "config", "core.bare", "false"]);
    git(home, [...gitArgs(config), "config", "core.autocrlf", "false"]);
    writeFileSync(join(config.git_dir, "info", "exclude"), vaultExcludes);
    mkdirSync(join(vault, "Projects"), { recursive: true });
    prepareScope(config, "Shared", false);
    initializeHistory(home, config);
    writeJson(configFile(home), config);
    return { status: "applied", ...details };
  });
}
function branchFor(cwd: string, ref: string, name?: string) {
  const fallback = () =>
    git(cwd, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], { optional: true }) ||
    (ref.startsWith("refs/heads/") ? ref.slice(11) : "");
  const selected = name ?? fallback();
  ensure(
    validBranch(selected) &&
      git(cwd, ["show-ref", "--verify", "--hash", fullRef(selected)], { optional: true }),
    "実在する --default-branch を指定してください。",
  );
  return selected;
}
function selectedClients(input: string | undefined, old?: Project): Client[] {
  if (input === undefined) return old?.allowed_clients ?? [...clients];
  const list = input === "" ? [] : input.split(",").map((c) => c.trim());
  ensure(
    list.every(isClient) && new Set(list).size === list.length,
    "--clients は許可する製品名をカンマ区切りで指定してください。",
  );
  return list;
}
// Unbinding keeps the project directory and history. A name alone is
// insufficient to attach them to a new checkout, even with --yes.
const ownerFile = (home: string, id: string) => join(home, "unbound-" + id + ".json");
export function canClaim(home: string, config: Config, id: string, common: string) {
  if (!validId(id) || config.projects.some((p) => p.id === id)) return false;
  const marker = ownerFile(home, id);
  if (existsSync(marker)) {
    const owner = readOptional<{ owner: string }>(marker)?.owner;
    return !!owner && projectIdentity(common, owner) === owner;
  }
  return !existsSync(join(config.vault_path, "Projects", id));
}

// Shared by bind and the setup wizard, including previews before a Vault exists.
export function planProject(
  config: Config,
  home: string,
  loc: ReturnType<typeof inspect>,
  opt: Options,
) {
  const existing = config.projects.find((p) => p.git_common_dir === loc.common);
  ensure(
    ![config.vault_path, config.git_dir, home].some(
      (p) => overlaps(p, loc.tree) || overlaps(p, loc.common),
    ),
    "開発案件と保存先が重複しています。",
  );
  const id =
    opt.project ??
    existing?.id ??
    basename(loc.tree)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  ensure(validId(id), "--project に英小文字・数字・ハイフンの案件名を指定してください。");
  ensure(!existing || id === existing.id, "登録済みの案件名を変更できません。");
  ensure(!config.projects.some((p) => p !== existing && p.id === id), "この案件名は使用中です。");
  ensure(
    existing || canClaim(home, config, id, loc.common),
    "以前の記憶が残っています。別のプロジェクト名を選んでください。",
  );
  const identity = projectIdentity(loc.common, existing?.git_identity);
  ensure(identity, "Git 管理領域を識別できません。");
  ensure(
    !existing?.git_identity || existing.git_identity === identity,
    "同じ場所に別のリポジトリがあります。以前の登録を解除し、別名で登録してください。",
  );
  const project = {
    id,
    git_common_dir: loc.common,
    git_identity: identity,
    default_branch: branchFor(loc.tree, loc.ref, opt["default-branch"] ?? existing?.default_branch),
    allowed_clients: selectedClients(opt.clients, existing),
    shared_read: opt["shared-read"] ?? existing?.shared_read ?? false,
    shared_write: opt["shared-write"] ?? existing?.shared_write ?? false,
  };
  ensure(
    !project.shared_write || project.shared_read,
    "共通への書き込みには読み取り許可が必要です。",
  );
  return project;
}
export async function bind(command: "bind" | "unbind", path: string, opt: Options) {
  const s = settings(opt.home);
  const { config, home } = s;
  const loc = inspect(directory(resolve(path)));
  const existing = config.projects.find((p) => p.git_common_dir === loc.common);
  const removing = command === "unbind";
  let project: Project;
  if (removing) {
    if (!existing) return { status: "unchanged" };
    project = existing;
  } else {
    requireStorage(s);
    project = planProject(config, home, loc, opt);
    if (JSON.stringify(existing) === JSON.stringify(project)) {
      ensure(
        plainDirectory(config.vault_path, "Projects", project.id, "Notes"),
        "登録済みの Notes がありません。",
      );
      return { status: "unchanged", project };
    }
  }
  const next = { ...config, projects: config.projects.filter((p) => p !== existing) };
  if (!removing) next.projects.push(project);
  validate(next);
  const reuse =
    !removing && !existing && existsSync(join(config.vault_path, "Projects", project.id));
  const details = { action: command, project, reuse };
  if (!opt.yes) return { status: "preview", ...details };
  return exclusive(join(home, "settings.lock"), () => {
    sameConfig(s);
    if (removing) writeJson(ownerFile(home, project.id), { owner: project.git_identity ?? null });
    else {
      ensure(
        existing || canClaim(home, config, project.id, loc.common),
        "保存先が変化しました。もう一度確認してください。",
      );
      ensure(
        project.git_identity === projectIdentity(loc.common, project.git_identity),
        "Git 管理領域が変化しました。",
      );
      prepareScope(config, "Projects/" + project.id, true);
    }
    writeJson(configFile(home), next);
    expireSessions(settings(home), Date.now());
    // The epoch already invalidates them, including during concurrent reads.
    const index = join(home, "hook-index");
    if (plainDirectory(home, "hook-index"))
      for (const item of readdirSync(index)) {
        if (item.startsWith(project.id + "-") && /^[a-z0-9-]+-[0-9a-f]{20}\.json$/.test(item))
          rmSync(join(index, item), { force: true });
      }
    return { status: "applied", ...details };
  });
}

// A registration alone does not establish that a client invoked the Hook.
function diagnostics(s: Settings) {
  const now = Date.now();
  const hooked = new Set<Client>(),
    read = new Set<Client>();
  const folder = join(s.home, "sessions");
  for (const file of existsSync(folder) ? readdirSync(folder) : []) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const state = getSession(s, file.slice(0, -5), now);
    if (!state || "blocked" in state) continue;
    hooked.add(state.client);
    if (Object.keys(state.read).length) read.add(state.client);
  }
  return clients.map((client) => ({
    client,
    status: !s.config.projects.some((p) => p.allowed_clients.includes(client))
      ? "unbound"
      : read.has(client)
        ? "read_observed"
        : hooked.has(client)
          ? "hook_observed"
          : "configured_only",
  }));
}

export function doctor(home: string) {
  if (!existsSync(configFile(home))) return { status: "not_installed", home };
  const s = settings(home);
  requireStorage(s);
  const { config } = s;
  const tracked = git(s.home, [...gitArgs(config), "rev-parse", "--absolute-git-dir"]);
  ensure(
    directory(tracked) === config.git_dir &&
      readFileSync(join(config.git_dir, "info", "exclude"), "utf8").includes("Handoffs/"),
    "分離 Git の設定が不完全です。",
  );
  const projects = config.projects.map((p) => ({
    id: p.id,
    enabled: p.allowed_clients,
    available:
      !!plainDirectory(config.vault_path, "Projects", p.id, "Notes") &&
      !!p.git_identity &&
      p.git_identity === projectIdentity(p.git_common_dir, p.git_identity),
  }));
  return {
    status: projects.every((p) => p.available) ? "ok" : "unavailable",
    home: s.home,
    vault: config.vault_path,
    history: "separate",
    projects,
    registration: projects.length ? "bound" : "unbound",
    clients: diagnostics(s),
    tools: [...readTools, "memory_apply"],
  };
}
