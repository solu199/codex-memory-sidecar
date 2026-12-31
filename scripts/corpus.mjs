// Deterministic, non-sensitive files for measuring a complete cold Hook and
// a warm stdio server. The caller creates a disposable Git project and Vault.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function digest(text) {
  return createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex").slice(0, 12);
}
export function corpus(repo, notes) {
  mkdirSync(join(repo, "rules"), { recursive: true });
  let total = 0;
  for (let n = 0; n < 200; n++) {
    const id = n.toString(16).padStart(8, "0");
    const title = ["配信", "正規化", "再送", "一覧", "承認"][n % 5] + "の条件 " + id;
    const filename = "rules/" + id + ".md";
    const proof = "# 条件\n所属 = " + n + "\n担当者 = 2\n";
    writeFileSync(join(repo, filename), (proof + "# 他の節\n説明\n").replaceAll("\n", "\r\n"), {
      flag: "wx",
    });
    const body = [
      "# " + title,
      "",
      "## 次の一手",
      "現在の設定と実行対象を先に確認する。",
      "",
      "## 例外",
      "この案件では担当者と対象範囲を変更の前に確認する。",
      "新規の場合は配信対象と検査件数を突き合わせ、記録と違う場合は承認者に確認する。\n".repeat(4),
    ].join("\n");
    const text = [
      "---",
      "memory_id: n_" + id,
      "memory_kind: lesson",
      "memory_topic: t_" + id,
      "memory_status: active",
      "aliases: [検査" + n + ", 支店" + n + "]",
      "tags: [検証, 事例]",
      "memory_sources: ['" + filename + "#条件']",
      "memory_verified_blobs: ['" + filename + "#条件@" + digest(proof) + "']",
      "memory_verified_body: " + JSON.stringify(digest(body)),
      'memory_verified_at: "2026-12-01T12:00:00Z"',
      "---",
      body,
    ]
      .join("\r\n")
      .replace(/(?<!\r)\n/g, "\r\n");
    total += Buffer.byteLength(text);
    writeFileSync(join(notes, title + ".md"), text, { flag: "wx" });
  }
  return { notes: 200, distinct_files: 200, total_bytes: total, mean_bytes: total / 200 };
}
