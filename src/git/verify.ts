import { Fault } from "../core/protocol.js";
import { plainText, excerpt, source, SourceFiles, type LocalSource } from "../core/sources.js";
import { digest } from "../core/text.js";
import { fullRef } from "../state/config.js";
import type { Binding } from "../scope/binding.js";
import { git, gitBytes } from "./run.js";

function waitForBaseline(): never {
  throw new Fault(
    "conflict",
    "基準ブランチ、HEAD、作業中の根拠が揃っていません。未確認の条件は review に残してください。",
  );
}

// Read by size, not by line: a blob may contain any number of embedded LFs.
export function blobs(cwd: string, expressions: string[], flags: string[] = []) {
  if (!expressions.length) return [];
  if (expressions.some((s) => /[\r\n\0]/.test(s)))
    throw new Fault("rejected", "無効なオブジェクト指定です。");
  const bytes = gitBytes(cwd, [...flags, "cat-file", "--batch"], {
    input: expressions.join("\n") + "\n",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10000,
  });
  let start = 0;
  const result = expressions.map(() => {
    const lf = bytes.indexOf(10, start);
    if (lf < 0) throw new Fault("unavailable", "オブジェクトを読み取れません。");
    const head = bytes.subarray(start, lf).toString("utf8");
    start = lf + 1;
    if (head.endsWith(" missing")) return;
    const hit = /^[a-f0-9]+ (\w+) (\d+)$/.exec(head);
    if (!hit) throw new Fault("unavailable", "オブジェクトを判別できません。");
    const end = start + Number(hit[2]);
    if (end >= bytes.length || bytes[end] !== 10)
      throw new Fault("unavailable", "不完全なオブジェクトです。");
    const body = bytes.subarray(start, end);
    start = end + 1;
    return hit[1] === "blob" ? body : undefined;
  });
  if (start !== bytes.length) throw new Fault("unavailable", "一括照合に失敗しました。");
  return result;
}

export function ancestor(tree: string, from: string, to: string) {
  try {
    git(tree, ["merge-base", "--is-ancestor", from, to]);
    return true;
  } catch {
    return false;
  }
}
export function verifySources(b: Binding, refs: string[]) {
  const sourceNames = [...new Set(refs)];
  const local = sourceNames.flatMap((s) => {
    const ref = source(s);
    return ref.type === "local" ? [{ name: s, ref }] : [];
  });
  if (!local.length) return;
  const { tree, commit, ref } = b.location;
  const base = fullRef(b.project.default_branch);
  if (ref === "HEAD" || !ancestor(tree, base, commit)) waitForBaseline();
  const paths = [...new Set(local.map(({ ref }) => ref.path))];
  const raw = blobs(
    tree,
    paths.flatMap((p) => [base + ":" + p, commit + ":" + p]),
  );
  const disk = new SourceFiles(tree);
  function at(idx: number, ref: LocalSource) {
    const data = raw[idx];
    if (!data) waitForBaseline();
    const obs = excerpt(plainText(data), ref);
    if (obs.state !== "ok") waitForBaseline();
    return obs.text.replaceAll("\r\n", "\n");
  }
  const checked = new Map<string, string>();
  for (const { ref, name } of local) {
    const i = paths.indexOf(ref.path) * 2,
      obs = disk.get(ref);
    if (obs.state !== "ok") waitForBaseline();
    const value = obs.text.replaceAll("\r\n", "\n");
    if (at(i, ref) !== value || at(i + 1, ref) !== value) waitForBaseline();
    checked.set(name, digest(value));
  }
  return checked;
}
