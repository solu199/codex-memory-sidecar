import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensure, Fault } from "../core/protocol.js";
import { hash, token } from "../core/text.js";
import { git } from "../git/run.js";
import { vaultGit, isolatedFlags } from "../git/vault.js";
import { settings, type Config } from "../state/config.js";
import { readOptional, writeJson } from "../state/files.js";
import { contains, plannedDir } from "../scope/path.js";
import { changeRecord } from "./changes.js";
import { head, nextId, saveHuman, split0, touched, humanChanges } from "./log.js";
import { managed, original, type FileEdit } from "./paths.js";
import { withWriter, publish } from "./transaction.js";
import { inspectUndo } from "./undo-check.js";

interface Preview {
  head: string;
  commit: string;
  epoch: string;
  signature: string;
}
function changed(): never {
  throw new Fault("changed", "確認した状態が変わりました。undo のプレビューを取り直してください。");
}
function target(c: Config, id: string) {
  const commits = split0(
    vaultGit(c, [
      "log",
      "-z",
      "--format=%H%n%B",
      "--grep=^Memory-\\(Change\\|Undo\\): " + id + "$",
    ]),
  );
  if (commits.length !== 1)
    throw new Fault("not_available", "変更番号が存在しないか、既に取り消されています。");
  const [commit, subject, ...body] = commits[0].split("\n");
  const scope = body.find((line) => line.startsWith("Memory-Scope: "))?.slice(14);
  ensure(
    scope &&
      /^(?:Shared|Projects\/[a-z0-9-]+)$/.test(scope) &&
      /^ai\((codex|claude-code|antigravity)\): /.test(subject) &&
      subject.endsWith(" [" + id + "]") &&
      body.includes("Memory-Change: " + id),
    "対象は AI の変更1件を指定してください。",
  );
  const files = touched(c, commit);
  ensure(files.length && files.every((p) => managed(scope, p)), "対象外のパスがあります。");
  return { commit, subject, scope, files };
}

// The detached worktree resolves its own .git pointer. Pass no main-tree
// --git-dir, --work-tree, index or environment override to the trial.
function trial(home: string, c: Config, entry: ReturnType<typeof target>) {
  const { scope, commit } = entry;
  const temp = plannedDir(join(home, "undo-" + token()));
  ensure(contains(home, temp) && !existsSync(temp), "一時作業場所を確認してください。");
  const run = (...args: string[]) => git(temp, [...isolatedFlags(c), ...args], { timeout: 15000 });
  vaultGit(c, ["worktree", "add", "--quiet", "--detach", temp, "HEAD"], { timeout: 20000 });
  try {
    const base = run("rev-parse", "HEAD");
    try {
      run("revert", "--no-commit", commit);
    } catch {
      const conflicts = split0(run("diff", "--name-only", "--diff-filter=U", "-z"));
      git(temp, [...isolatedFlags(c), "revert", "--abort"], { optional: true });
      if (run("rev-parse", "HEAD") !== base || run("status", "--porcelain"))
        throw new Fault("conflict", "検査用の作業ツリーで競合しました。原本は変更していません。");
      throw new Fault(
        "conflict",
        "後の編集と競合しています。原本は変更していません。 " + conflicts.join("、"),
      );
    }
    const paths = split0(run("diff", "--cached", "--no-renames", "--name-only", "-z"));
    ensure(
      paths.every((path) => entry.files.includes(path) && managed(scope, path)),
      "取り消し範囲が変化しました。",
    );
    const kept = paths.filter((path) => !path.startsWith(scope + "/Changes/"));
    // Reverting the last entry may remove its parent directory in the
    // trial tree. A staged deletion is authoritative, never a read error.
    const gone = new Set(
      split0(run("diff", "--cached", "--no-renames", "--diff-filter=D", "--name-only", "-z")),
    );
    const files: FileEdit[] = kept.map((path) => ({
      path,
      before: original(c.vault_path, scope, path),
      after: gone.has(path) ? null : original(temp, scope, path),
    }));
    if (!files.length || files.some((f) => f.before === f.after))
      throw new Fault("conflict", "戻す差分を特定できません。");
    const diff = run(
      "diff",
      "--cached",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--",
      ...kept,
    );
    return { files, diff };
  } finally {
    if (plannedDir(temp) === temp && contains(home, temp))
      vaultGit(c, ["worktree", "remove", "--force", temp], { timeout: 20000 });
  }
}

export async function undo(home: string, id: string, yes: boolean) {
  ensure(/^CH-\d{3,}$/.test(id), "undo CH-001 のように変更番号を指定してください。");
  const s = settings(home),
    c = s.config;
  return withWriter(s, async () => {
    const { scope, commit, subject, ...rest } = target(c, id);
    const file = join(s.home, "previews", id + ".json");
    const preview = readOptional<Preview>(file);
    if (yes) {
      ensure(preview, "最初に --yes なしで差分を確認してください。");
      if (
        preview.epoch !== s.epoch ||
        preview.commit !== commit ||
        preview.head !== head(c) ||
        humanChanges(c, scope).length
      )
        changed();
    } else await saveHuman(c, scope);
    const base = head(c);
    const { files, diff } = trial(s.home, c, { scope, commit, subject, ...rest });
    const { affected, targets, signature } = await inspectUndo(c, scope, files);
    if (base !== head(c) || settings(home).epoch !== s.epoch || humanChanges(c, scope).length)
      changed();
    const proof = hash(JSON.stringify([files, signature]));
    if (!yes) {
      writeJson(file, { head: base, epoch: s.epoch, commit, signature: proof });
      return {
        status: "preview",
        undo: id,
        scope,
        subject,
        targets,
        affected,
        diff,
        confirm: "undo " + id + " --yes",
      };
    }
    if (preview?.signature !== proof) changed();
    const change = nextId(c);
    const log = changeRecord(
      scope,
      change,
      Date.now(),
      "human",
      "undo",
      id + " を取り消しました。",
      targets,
    );
    await publish(s, {
      change,
      scope,
      files: [...files, log],
      undo: id,
      subject: "undo: " + id,
      recheck: async () => {
        if (
          base !== head(c) ||
          settings(home).epoch !== s.epoch ||
          (await inspectUndo(c, scope, files)).signature !== signature
        )
          changed();
      },
    });
    rmSync(file, { force: true });
    return { status: "applied", undo: id, scope, change_id: change, affected, targets };
  });
}
