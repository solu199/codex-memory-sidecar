import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ensure, Fault } from "../core/protocol.js";
import { vaultGit, vaultArgs } from "../git/vault.js";
import { blobs } from "../git/verify.js";
import type { Config } from "../state/config.js";
import { properties, splitMarkdown } from "../vault/markdown.js";
import { managed, original, type FileEdit } from "./paths.js";

export const head = (c: Config) => vaultGit(c, ["rev-parse", "--verify", "HEAD"]);
export const split0 = (s: string) => s.split("\0").filter(Boolean);
export function nextId(c: Config) {
  const history = vaultGit(c, ["log", "--format=%(trailers:key=Memory-Change,valueonly)"]);
  const last = /^CH-(\d{3,})$/m.exec(history);
  return "CH-" + String(Number(last?.[1] ?? 0) + 1).padStart(3, "0");
}
export function touched(c: Config, commit: string) {
  return split0(
    vaultGit(c, ["diff-tree", "--no-commit-id", "-r", "--no-renames", "-z", "--name-only", commit]),
  );
}

function pathsCommand(c: Config, args: string[], paths: string[]) {
  if (!paths.length) return;
  // Avoid the Windows command-line length limit on the first human snapshot.
  if (paths.join(" ").length > 12000) {
    vaultGit(c, [...args, "--pathspec-from-file=-", "--pathspec-file-nul"], {
      input: paths.join("\0") + "\0",
      timeout: 15000,
    });
  } else vaultGit(c, [...args, "--", ...paths], { timeout: 15000 });
}
export function commitFiles(c: Config, scope: string, files: FileEdit[], message: string) {
  const paths = files.map((f) => f.path);
  const added = files.filter((f) => f.before === null && f.after !== null).map((f) => f.path);
  ensure(
    paths.length && new Set(paths).size === paths.length && paths.every((p) => managed(scope, p)),
    "対象ファイルの指定が不正です。",
  );
  const modified = files.filter((f) => f.before !== null && f.after !== null).map((f) => f.path);
  // Re-read tracked content even if the index stat cache says "clean".
  pathsCommand(c, ["add", "--renormalize"], modified);
  pathsCommand(c, ["add", "--intent-to-add"], added);
  pathsCommand(c, ["commit", "--only", "--quiet", "-m", message], paths);
  const commit = head(c);
  const actual = touched(c, commit);
  ensure(
    actual.length === paths.length && actual.every((p) => paths.includes(p)),
    "確定対象が予定と異なります。",
  );
  const content = blobs(
    c.vault_path,
    paths.map((p) => commit + ":" + p),
    vaultArgs(c),
  );
  for (const [i, f] of files.entries()) {
    ensure(
      f.after === null ? content[i] === undefined : content[i]?.equals(Buffer.from(f.after)),
      "コミットと予定内容が異なります。",
    );
  }
  return commit;
}

export function humanChanges(c: Config, scope: string) {
  if (
    [
      "MERGE_HEAD",
      "REVERT_HEAD",
      "CHERRY_PICK_HEAD",
      "index.lock",
      "rebase-apply",
      "rebase-merge",
    ].some((k) => existsSync(join(c.git_dir, k))) ||
    vaultGit(c, ["ls-files", "-u", "-z"])
  )
    throw new Fault("busy", "分離 Git に未完了の処理があります。");
  const entries = split0(
    vaultGit(c, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--no-renames",
      "-z",
      "--",
      scope,
    ]),
  );
  // Sync clients may restore both size and mtime. Git on Windows can then
  // omit a save from status. Compare the raw bytes with the tracked blob
  // only in this scope. A preview must leave the index untouched.
  const candidates = new Map<
    string,
    { path: string; oid?: string; added?: boolean; deleted?: boolean }
  >();
  for (const row of split0(vaultGit(c, ["ls-files", "--stage", "-z", "--", scope]))) {
    const match = /^100(?:644|755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/.exec(row);
    if (match) candidates.set(match[2], { path: match[2], oid: match[1] });
  }
  for (const entry of entries) {
    const path = entry.slice(3);
    if (entry[0] !== " " && entry[0] !== "?")
      throw new Fault("conflict", "対象内のステージ済み差分を先に確認してください。");
    candidates.set(path, { path, added: entry.startsWith("??"), deleted: entry.startsWith(" D") });
  }
  const changes: FileEdit[] = [];
  for (const { path, oid, added, deleted } of candidates.values()) {
    if (!managed(scope, path)) continue;
    if (deleted) {
      changes.push({ path, before: "", after: null });
      continue;
    }
    try {
      const text = original(c.vault_path, scope, path);
      if (text === null) throw new Fault("changed", "人の編集を再読してください。");
      if (oid) {
        const object = createHash(oid.length === 40 ? "sha1" : "sha256")
          .update("blob " + Buffer.byteLength(text) + "\0")
          .update(text)
          .digest("hex");
        if (object === oid) continue;
      }
      changes.push({ path, before: added ? null : "", after: text });
    } catch (err) {
      if (!(err instanceof Fault && err.status === "rejected")) throw err;
      // Symlinks, non-text or sensitive human notes never enter the history.
    }
  }
  return changes;
}

async function idOf(text: string | null | undefined) {
  const front = text && splitMarkdown(text)?.front;
  if (!front) return;
  const id = (await properties(front))?.memory_id;
  return typeof id === "string" && /^n_[a-z0-9]{8}$/.test(id) ? id : undefined;
}
// A human rename is a deletion and an addition. Match IDs only for such
// pairs; never stage or return the contents of a neighbouring scope.
async function checkMoves(c: Config, scope: string, files: FileEdit[]) {
  const added = files.filter((f) => f.before === null && f.path.startsWith(scope + "/Notes/"));
  const deleted = files.filter((f) => f.after === null && f.path.startsWith(scope + "/Notes/"));
  const ids = new Set<string>();
  for (const f of added) {
    const id = await idOf(f.after);
    if (id) ids.add(id);
  }
  if (!ids.size && !deleted.length) return;
  const others = split0(
    vaultGit(c, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--no-renames",
      "-z",
      "--",
      "Projects",
      "Shared",
    ]),
  ).flatMap((row) => {
    const path = row.slice(3);
    const area = /^(Projects\/[a-z0-9-]+|Shared)\/Notes\//.exec(path)?.[1];
    if (!area || area === scope || !managed(area, path)) return [];
    return [{ area, path, status: row.slice(0, 2) }];
  });
  const removed = others.filter((f) => f.status.includes("D"));
  const newOnes = others.filter((f) => f.status === "??" || f.status.includes("A"));
  const names = [...(ids.size ? removed : []), ...(newOnes.length ? deleted : [])];
  if (!names.length) return;
  const objects = blobs(
    c.vault_path,
    names.map((f) => "HEAD:" + f.path),
    vaultArgs(c),
  );
  const before = new Set<string>();
  function stop(): never {
    throw new Fault("conflict", "スコープをまたぐ ID の移動を確認してください。");
  }
  for (const [i, previous] of objects.entries()) {
    const id = await idOf(previous?.toString("utf8"));
    if (!id) continue;
    if (names[i].path.startsWith(scope + "/")) before.add(id);
    else if (ids.has(id)) stop();
  }
  if (before.size)
    for (const next of newOnes) {
      let text;
      try {
        text = original(c.vault_path, next.area, next.path);
      } catch {
        continue;
      }
      const id = await idOf(text);
      if (id && before.has(id)) stop();
    }
}
export async function saveHuman(c: Config, scope: string) {
  const files = humanChanges(c, scope);
  if (!files.length) return;
  await checkMoves(c, scope, files);
  return commitFiles(c, scope, files, "human: obsidian edits");
}
