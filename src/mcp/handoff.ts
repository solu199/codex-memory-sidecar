import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensure, Fault } from "../core/protocol.js";
import type { Binding } from "../scope/binding.js";
import { plainDirectory } from "../scope/path.js";
import { instant } from "../vault/markdown.js";
import { folder, handoffFile, handoffList, lifetime } from "../vault/handoff.js";
import type { Apply } from "./apply-schema.js";

export function changeHandoff(b: Binding, a: Apply, now: number, request_id: string) {
  const root = b.settings.config.vault_path;
  const parts = folder(b);
  ensure(plainDirectory(root, ...parts.slice(0, 3)), "引き継ぎ先を確認してください。");
  const { active, entries } = handoffList(b, now);
  function discard(e: (typeof entries)[number]) {
    if (readFileSync(e.path, "utf8") !== e.raw)
      throw new Fault("changed", "引き継ぎを再読してください。");
    unlinkSync(e.path);
  }
  if (a.withdraw) {
    const e = active.find((x) => x.data.request_id === a.withdraw);
    if (!e) throw new Fault("not_available", "この作業場所で有効な引き継ぎがありません。");
    discard(e);
    return { status: "applied", request_id, withdrawn: a.withdraw };
  }
  const expires = Math.min(now + lifetime, instant(a.until, Infinity));
  ensure(expires > now, "有効な終了日時を指定してください。");
  const until = new Date(expires).toISOString();
  ensure(!entries.some((e) => e.data.request_id === request_id), "同じ引き継ぎ番号が存在します。");
  for (const count of [4, 5]) {
    const dir = parts.slice(0, count);
    mkdirSync(join(root, ...dir), { recursive: true });
    ensure(plainDirectory(root, ...dir), "引き継ぎ先の実パスを確認してください。");
  }
  const header = {
    request_id,
    at: now,
    until,
    ref: b.location.ref,
    commit: b.location.commit,
    order: (entries[0]?.order ?? 0) + 1,
  };
  const text =
    "---\n" +
    JSON.stringify(header) +
    "\n---\n# 引き継ぎ\n\n- 完了　" +
    a.done +
    "\n- 未確認　" +
    a.unknown +
    "\n- 次の一手　" +
    a.next +
    "\n";
  writeFileSync(join(root, ...parts, handoffFile(request_id)), text, { flag: "wx", mode: 0o600 });
  for (const old of entries) if (old !== active[0]) discard(old);
  return { status: "applied", request_id, until };
}
