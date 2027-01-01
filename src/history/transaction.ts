import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Fault, ensure } from "../core/protocol.js";
import { hash } from "../core/text.js";
import { blobs } from "../git/verify.js";
import { initializeHistory, vaultArgs, vaultGit } from "../git/vault.js";
import type { Config, Settings } from "../state/config.js";
import { exclusive, readOptional, writeJson } from "../state/files.js";
import { pendingPath } from "../state/pending.js";
import { head, commitFiles, touched, saveHuman } from "./log.js";
import { checkEdit, put, managed, type FileEdit } from "./paths.js";

export interface Receipt {
  key: string;
  signature: string;
  result: Record<string, unknown>;
}
interface Pending {
  pid: number;
  at: string;
  scope: string;
  change: string;
  base: string;
  files: { path: string; before: string | null; after: string | null }[];
  receipt?: Receipt;
}
const fingerprint = (text: string | null) => (text === null ? null : hash(text));
const receiptPath = (s: Settings, key: string) => join(s.home, "requests", key + ".json");
export function replay(s: Settings, key: string, signature: string) {
  const path = receiptPath(s, key);
  if (!existsSync(path)) return;
  const old = readOptional<Receipt>(path);
  if (!old?.result || old.key !== key)
    throw new Fault("recovery_required", "依頼の確定記録を確認してください。");
  ensure(old.signature === signature, "同じ request_id が別の内容で使用されています。");
  return old.result;
}
export function acknowledge(s: Settings, r?: Receipt) {
  if (r) {
    ensure(/^[0-9a-f]{64}$/.test(r.key), "依頼の参照が不正です。");
    writeJson(receiptPath(s, r.key), r);
  }
}

// A crash after Git committed but before the transport acknowledged it can be
// closed only by matching the exact parent, change, paths and committed bytes.
function recoverCommitted(s: Settings) {
  const path = pendingPath(s.home);
  if (!existsSync(path)) return;
  const p = readOptional<Pending>(path),
    c = s.config;
  function halt(): never {
    throw new Fault(
      "recovery_required",
      "未確定の差分があります。原本・索引・HEAD と pending.json を比較してください。",
    );
  }
  if (
    !p?.files?.length ||
    !/^CH-\d{3,}$/.test(p.change) ||
    !p.files.every((f) => managed(p.scope, f.path))
  )
    return halt();
  const commit = head(c);
  if (
    commit === p.base ||
    vaultGit(c, [
      "show",
      "-s",
      "--format=%P%n%(trailers:key=Memory-Change,valueonly)",
      commit,
    ]).trim() !==
      p.base + "\n" + p.change
  )
    return halt();
  const paths = touched(c, commit);
  if (paths.length !== p.files.length || !p.files.every((f) => paths.includes(f.path)))
    return halt();
  const objects = blobs(
    c.vault_path,
    p.files.map((f) => commit + ":" + f.path),
    vaultArgs(c),
  );
  if (!p.files.every((f, i) => (objects[i] ? hash(objects[i]!) : null) === f.after)) return halt();
  acknowledge(s, p.receipt);
  rmSync(path);
}
export async function withWriter<T>(s: Settings, fn: () => Promise<T>) {
  return exclusive(
    join(s.home, "write.lock"),
    async () => {
      initializeHistory(s.home, s.config);
      recoverCommitted(s);
      return await fn();
    },
    5000,
  );
}

export interface Batch {
  scope: string;
  change: string;
  subject: string;
  files: FileEdit[];
  receipt?: Receipt;
  undo?: string;
  recheck: () => Promise<void>;
}
export type WriteObserver = (phase: "replaced" | "committed", file: string) => void;
// A human snapshot can omit untracked files ignored by Git. Never replace
// or retire a note without its exact original in the parent of the AI commit.
function checkSnapshot(c: Config, base: string, files: FileEdit[]) {
  const saved = blobs(
    c.vault_path,
    files.map((f) => base + ":" + f.path),
    vaultArgs(c),
  );
  for (const [i, f] of files.entries()) {
    if (f.before === null ? saved[i] !== undefined : !saved[i]?.equals(Buffer.from(f.before)))
      throw new Fault(
        "conflict",
        "原文を履歴に保存できません。保管庫の Git 除外設定と原本を確認してください。",
      );
  }
  const added = files.filter((f) => f.before === null).map((f) => f.path);
  // check-ignore reads literal filenames on stdin and rejects Git pathspec
  // magic. Exit 1 means that none matched. Any actual Git error must stop us.
  if (
    added.length &&
    vaultGit(c, ["--no-literal-pathspecs", "check-ignore", "--stdin", "-z"], {
      input: added.join("\0") + "\0",
      allowExitCode: 1,
    })
  )
    throw new Fault(
      "conflict",
      "作成先が分離 Git の対象外です。保管庫の除外設定を確認してください。",
    );
}

export async function publish(s: Settings, batch: Batch, observe?: WriteObserver) {
  const { scope, change, subject, files, receipt, undo } = batch,
    c = s.config;
  ensure(files.length > 0 && files.every((f) => f.before !== f.after), "変更対象が空です。");
  for (const f of files) checkEdit(c, scope, f);
  await saveHuman(c, scope);
  const base = head(c);
  checkSnapshot(c, base, files);
  await batch.recheck();
  for (const f of files) checkEdit(c, scope, f);
  const path = pendingPath(s.home);
  const pending: Pending = {
    pid: process.pid,
    at: new Date().toISOString(),
    scope,
    change,
    base,
    receipt,
    files: files.map((f) => ({
      path: f.path,
      before: fingerprint(f.before),
      after: fingerprint(f.after),
    })),
  };
  const message =
    subject +
    " [" +
    change +
    "]\n\nMemory-Change: " +
    change +
    "\nMemory-Scope: " +
    scope +
    (undo ? "\nMemory-Undo: " + undo : "") +
    (receipt ? "\nMemory-Request: " + receipt.key : "");
  writeJson(path, pending);
  let changed = false;
  try {
    for (const f of files) {
      await put(c, scope, f);
      changed = true;
      observe?.("replaced", f.path);
    }
    for (const f of files) checkEdit(c, scope, { ...f, before: f.after });
    commitFiles(c, scope, files, message);
    observe?.("committed", change);
    acknowledge(s, receipt);
    rmSync(path);
  } catch (error) {
    if (!changed && error instanceof Fault && error.status === "changed") {
      rmSync(path);
      throw error;
    }
    // Keep the failing operation for local diagnostics, never in MCP output.
    throw new Fault("recovery_required", "確定を確認できません。未完了の変更を調べてください。", {
      cause: error,
    });
  }
}
