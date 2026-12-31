import { existsSync, readFileSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { catalogFor } from "../core/freshness.js";
import { Fault } from "../core/protocol.js";
import { collisions } from "../core/select.js";
import { ancestor } from "../git/verify.js";
import { inspect } from "../git/run.js";
import { vaultGit, identity } from "../git/vault.js";
import { lookup } from "../scope/binding.js";
import { fullRef, settings, type Project, type Settings } from "../state/config.js";
import { toolsSeen } from "../state/observed.js";
import { pendingPath } from "../state/pending.js";
import { current } from "../vault/scan.js";
import { doctor, type Options } from "./admin.js";
import { allTools, profileStatus } from "./profiles.js";

function groups(map: Map<string, Set<string>>) {
  const seen = new Set<string>();
  let count = 0;
  for (const key of map.keys()) {
    if (seen.has(key)) continue;
    const stack = [key];
    count++;
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(map.get(id) ?? []));
    }
  }
  return count;
}

async function inspectProject(s: Settings, p: Project, path?: string) {
  const base = { id: p.id, default_branch: p.default_branch };
  if (!p.allowed_clients.length) return { ...base, status: "disabled" };
  const tree =
    path ?? (basename(p.git_common_dir) === ".git" ? dirname(p.git_common_dir) : undefined);
  if (!tree) return { ...base, status: "unconfirmed" };
  try {
    const where = inspect(tree);
    if (where.common !== p.git_common_dir) return { ...base, status: "unconfirmed" };
    const b = lookup(s, p.allowed_clients[0], where);
    const now = Date.now(),
      view = await catalogFor(b, now);
    const count = (value: string | null) => view.notes.filter((n) => n.freshness === value).length;
    const conflicts = groups(collisions(view.notes.filter((n) => current(n, now))));
    const baseline =
      where.ref === "HEAD"
        ? "detached"
        : ancestor(where.tree, fullRef(p.default_branch), where.commit)
          ? "reachable"
          : "unconfirmed";
    const attention =
      Object.values(view.skipped).some(Boolean) || baseline !== "reachable" || conflicts > 0;
    const reasons: Record<string, number> = {};
    for (const n of view.notes)
      if (n.sources.length)
        for (const reason of new Set(n.assessment?.unknown.map((s) => s.split(":").at(-1)!) ?? []))
          reasons[reason] = (reasons[reason] ?? 0) + 1;
    return {
      ...base,
      status: attention ? "attention" : "ok",
      tree: where.tree,
      baseline,
      notes: view.notes.length,
      skipped: view.skipped,
      duplicate_ids: view.duplicates.size,
      freshness: {
        fresh: count("fresh"),
        modified: count("stale_modified"),
        missing: count("stale_missing"),
        unchecked: view.notes.filter((n) => n.freshness === null && n.sources.length).length,
        without_sources: view.notes.filter((n) => !n.sources.length).length,
        reasons,
      },
      reviews: view.notes.filter((n) => n.status === "review").length,
      conflicts,
    };
  } catch (error) {
    return { ...base, status: error instanceof Fault ? error.status : "unavailable" };
  }
}

export async function diagnose(opt: Options, dist: string, workspace?: string) {
  const base = doctor(opt.home);
  if (!base.clients) return base;
  const s = settings(opt.home),
    c = s.config;
  const config = vaultGit(c, ["config", "--local", "--list"]).split(/\r?\n/);
  const pending = existsSync(pendingPath(s.home)),
    history = {
      directory: c.git_dir,
      identity: Object.entries(identity).every(([name, value]) =>
        config.includes(name + "=" + value),
      ),
      head: !!vaultGit(c, ["rev-parse", "--verify", "HEAD"], { optional: true }),
      isolated: !existsSync(join(c.vault_path, ".git")) && !vaultGit(c, ["remote"]),
      excludes: [".obsidian/", ".trash/", "Handoffs/", "*.tmp"].every((name) =>
        readFileSync(join(c.git_dir, "info/exclude"), "utf8").includes(name),
      ),
      pending,
      busy:
        ["index.lock", "MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD"].some((name) =>
          existsSync(join(c.git_dir, name)),
        ) || existsSync(join(s.home, "write.lock")),
    };
  const host = base.clients.map((entry) => {
    const profile = opt.profile
      ? profileStatus(entry.client, opt.profile, s.home, dist)
      : undefined;
    const seen = toolsSeen(s, entry.client, allTools);
    const hook = entry.status === "hook_observed" || entry.status === "read_observed";
    const state =
      profile &&
      ["conflict", "unavailable", "not_installed", "incomplete", "disabled"].includes(
        profile.status,
      )
        ? profile.status
        : hook && seen.length
          ? "hook_and_mcp_observed"
          : hook
            ? entry.status
            : seen.length
              ? "mcp_observed"
              : (profile?.status ?? entry.status);
    return { ...entry, profile, status: state, hook_observed: hook, tools_observed: seen };
  });
  const selected = workspace ? inspect(resolve(workspace)) : undefined;
  if (selected && !c.projects.some((p) => p.git_common_dir === selected.common))
    throw new Fault("scope_unbound", "指定の作業場所は登録されていません。");
  const workspaces = await Promise.all(
    c.projects.map((p) =>
      inspectProject(s, p, selected?.common === p.git_common_dir ? selected.tree : undefined),
    ),
  );
  const needs =
    history.busy ||
    !history.identity ||
    !history.head ||
    !history.excludes ||
    !history.isolated ||
    host.some((h) => ["conflict", "unavailable", "incomplete", "disabled"].includes(h.status)) ||
    workspaces.some((w) => !["ok", "disabled"].includes(w.status));
  return {
    ...base,
    clients: host,
    tools: allTools,
    history_checks: history,
    workspaces,
    status: pending
      ? "recovery_required"
      : base.status !== "ok"
        ? base.status
        : needs
          ? "attention"
          : "ok",
    recovery: pending
      ? "pending.json と HEAD、索引、対象の原本を比較し、未確定の内容を人の保存に混ぜないでください。"
      : undefined,
  };
}
