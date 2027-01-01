import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { bind, canClaim, doctor, planProject, setup } from "./admin.js";
import { profilePlan } from "./profiles.js";
import { ensure, Fault, isClient, type Client } from "../core/protocol.js";
import { hash } from "../core/text.js";
import { inspect } from "../git/run.js";
import {
  directory,
  localAbsolute,
  nearestTree,
  overlaps,
  plannedDir,
  slash,
} from "../scope/path.js";
import { settings, validId, type Config } from "../state/config.js";
import { exclusive } from "../state/files.js";

export interface Selection {
  folder: string;
  clients: Client[];
  name?: string;
  vault?: string;
  write?: boolean;
  obsidian?: boolean;
  confirm?: string;
}
export interface Target {
  profile: string;
  home: string;
  sourceDist: string;
  program: string;
  staging?: string;
  executable: string;
  deploy: () => void;
}

function suggest(home: string, config: Config, tree: string, common: string) {
  const slug = basename(tree)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-|-$/g, "");
  if (canClaim(home, config, slug, common)) return slug;
  const base = validId(slug) ? slug.slice(0, 37) : "project";
  return base + "-" + hash(common).slice(0, 8);
}

const names = { codex: "Codex", "claude-code": "Claude Code", antigravity: "Antigravity" };
const display = (list: Client[]) => list.map((c) => names[c]).join("、");

// The UI passes selections, never a destination for executable code or an arbitrary command.
export async function wizard(input: Selection, target: Target) {
  const { folder, clients } = input;
  ensure(
    Array.isArray(clients) &&
      clients.length &&
      clients.every(isClient) &&
      new Set(clients).size === clients.length,
    "使う製品を選んでください。",
  );
  ensure(
    typeof folder === "string" && localAbsolute(folder),
    "この PC の Git プロジェクトを選んでください。",
  );
  const { profile, sourceDist, executable } = target;
  const staging = target.staging && plannedDir(target.staging);
  const home = plannedDir(target.home),
    program = plannedDir(target.program),
    dist = join(program, "dist");
  const current = existsSync(join(home, "config.json")) ? settings(home) : undefined;
  ensure(!input.vault || localAbsolute(input.vault), "保管庫の場所を確認してください。");
  const vault = plannedDir(
    input.vault || current?.config.vault_path || join(profile, "Documents", "Memory Sidecar"),
  );
  ensure(
    !staging || ![vault, home, program].some((p) => overlaps(p, staging)),
    "一時展開先には設定や保管庫を保存できません。",
  );
  const config: Config = current?.config ?? {
    vault_path: vault,
    git_dir: slash(join(home, "vault.git")),
    projects: [],
  };
  const loc = inspect(directory(folder));
  ensure(
    ![vault, home, loc.tree, loc.common].some((path) => overlaps(program, path)) &&
      !nearestTree(program),
    "本体・プロジェクト・設定・保管庫は別々の場所に置いてください。",
  );
  const previous = config.projects.find((p) => p.git_common_dir === loc.common);
  const id = input.name?.trim() || previous?.id || suggest(home, config, loc.tree, loc.common);
  const options = {
    home,
    project: id,
    clients: [...new Set([...(previous?.allowed_clients ?? []), ...clients])].join(","),
  };
  const project = planProject(config, home, loc, options);
  await setup({ home, vault }, dist);
  const notes = join(vault, "Projects", id, "Notes");
  if (current) await bind("bind", loc.tree, options);
  const profiles = profilePlan(clients, profile, home, sourceDist, input.write ? "write" : "read", {
    dist,
    executable,
    keepAccess: !input.write,
  });
  const protectedPaths = [
    loc.tree,
    loc.common,
    vault,
    home,
    program,
    ...(staging ? [staging] : []),
  ];
  for (const { hooks, mcp, skills_dir } of profiles.summary) {
    ensure(
      [hooks, mcp, skills_dir].every(
        (path) => !protectedPaths.some((root) => overlaps(root, slash(path))),
      ),
      "製品設定の保存先がプロジェクト・保管庫・本体・設定・展開先と重なっています。別の場所を選んでください。",
    );
  }
  const app = join(vault, ".obsidian", "app.json");
  const preset = !!input.obsidian && !current;
  const fresh = !existsSync(program);
  const changes = profiles.summary.flatMap((p) => p.changes);
  const changed =
    fresh || !current || JSON.stringify(previous) !== JSON.stringify(project) || profiles.changed;
  const plan = {
    folder: loc.tree,
    name: id,
    vault,
    notes,
    home,
    program,
    executable,
    project,
    changed,
    fresh,
    preset,
    products: profiles.summary.map((p) => {
      const writing = input.write || p.tools.includes("memory_apply");
      return (
        names[p.client] +
        "　" +
        (writing ? "読み書き" : "読み取り") +
        "　·　Hook " +
        p.expected_hooks +
        " 件 / MCP / スキル 5 件" +
        (p.disabled ? "　（無効設定を維持）" : "")
      );
    }),
    allowed: display(project.allowed_clients),
    files: preset ? [...changes, app] : changes,
    current: !!current,
    hook: slash(join(dist, "hook.js")),
  };
  const stamp = hash(
    JSON.stringify([
      plan,
      current?.epoch,
      changes.map((path) => (existsSync(path) ? hash(readFileSync(path)) : null)),
    ]),
  );
  if (input.confirm === undefined) return { ...plan, stamp, status: "preview" };
  ensure(input.confirm === stamp, "確認後に設定が変わりました。内容をもう一度確認してください。");
  if (changed) {
    if (fresh) target.deploy();
    // Publish the client configuration last. Storage and binding are safe to retry.
    try {
      if (!current) await setup({ home, vault, yes: true }, dist);
      if (preset) {
        mkdirSync(join(vault, ".obsidian"), { recursive: true });
        ensure(
          plannedDir(join(vault, ".obsidian")) === slash(join(vault, ".obsidian")),
          "保管庫内のリンクを確認してください。",
        );
        writeFileSync(
          app,
          JSON.stringify(
            { newFileLocation: "folder", newFileFolderPath: "Projects/" + id + "/Notes" },
            null,
            2,
          ) + "\n",
          { flag: "wx" },
        );
      }
      await bind("bind", loc.tree, { ...options, yes: true });
      if (profiles.changed) await exclusive(join(home, "settings.lock"), () => profiles.commit());
    } catch (error) {
      const message =
        error instanceof Fault
          ? error.message
          : "対象ファイルの場所と書き込み権限を確認してください。";
      throw new Fault(
        "unavailable",
        "一部の準備が済んでいる場合があります。" +
          message +
          " 内容を再確認して再試行してください。",
      );
    }
  }
  const report = doctor(home);
  ensure(
    report.projects?.some((p) => p.id === id && p.available),
    "登録後にプロジェクトを確認できませんでした。",
  );
  return { ...plan, status: changed ? "applied" : "unchanged", stamp };
}
