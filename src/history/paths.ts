import { isUtf8 } from "node:buffer";
import { lstatSync, readFileSync, linkSync, rmSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Fault, ensure } from "../core/protocol.js";
import { token } from "../core/text.js";
import { plainDirectory } from "../scope/path.js";
import { containsLikelySecret } from "../secret-detection.js";
import type { Config } from "../state/config.js";

export interface FileEdit {
  path: string;
  before: string | null;
  after: string | null;
}
export function managed(scope: string, path: string) {
  if (!path.startsWith(scope + "/") || /[\\:\p{Cc}]/u.test(path) || containsLikelySecret(path))
    return false;
  const suffix = path.slice(scope.length + 1);
  return (
    /^(Notes|Archive|Changes)\/.+\.md$/i.test(suffix) &&
    ["Notes", "Archive", "Changes"].includes(suffix.split("/")[0]) &&
    suffix.split("/").every((p) => !!p && !p.startsWith(".") && !/[ .]$/.test(p))
  );
}

function destination(root: string, scope: string, path: string) {
  ensure(managed(scope, path), "許可された Markdown を指定してください。");
  const parent = path.split("/").slice(0, -1);
  ensure(plainDirectory(root, ...parent), "保管先の実パスを確認してください。");
  return join(root, path);
}
export function original(root: string, scope: string, path: string) {
  const file = destination(root, scope, path);
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return null;
  ensure(
    entry.isFile() && !entry.isSymbolicLink() && entry.nlink === 1,
    "リンク先には書き込めません。",
  );
  const raw = readFileSync(file);
  ensure(isUtf8(raw) && !raw.includes(0), "UTF-8 の Markdown が必要です。");
  const text = raw.toString("utf8");
  ensure(!containsLikelySecret(text), "秘密情報を含む可能性があります。");
  return text;
}
export function checkEdit(config: Config, scope: string, change: FileEdit) {
  if (change.after !== null)
    ensure(
      !containsLikelySecret(change.after) && !change.after.includes("\0"),
      "書き込み内容を確認してください。",
    );
  if (original(config.vault_path, scope, change.path) !== change.before)
    throw new Fault("changed", "保存前に原本が変化しました。");
}
export async function put(config: Config, scope: string, change: FileEdit) {
  const root = config.vault_path,
    file = destination(root, scope, change.path);
  const tmp = join(root, ...change.path.split("/").slice(0, -1), "." + token() + ".tmp");
  let created = false;
  try {
    if (change.after !== null) {
      writeFileSync(tmp, change.after, { flag: "wx", mode: 0o600 });
      created = true;
    }
    for (let attempt = 0; ; attempt++) {
      try {
        checkEdit(config, scope, change);
        if (change.after === null) rmSync(file);
        else if (change.before === null)
          linkSync(tmp, file); // exclusive create
        else renameSync(tmp, file);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") throw new Fault("changed", "新しい同名ファイルがあります。");
        if (!["EBUSY", "EACCES", "EPERM"].includes(code ?? "") || attempt === 3) throw error;
        await delay(20 * (attempt + 1));
      }
    }
  } finally {
    if (created) rmSync(tmp, { force: true });
  }
}
