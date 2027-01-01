import { describe, it, expect } from "vitest";
import { join } from "node:path";
import {
  writeFileSync,
  rmSync,
  readFileSync,
  symlinkSync,
  mkdirSync,
  statSync,
  utimesSync,
} from "node:fs";
import { fixture, ag, md } from "./fixture.js";
import { git, inspect, sameHead } from "../src/git/run.js";
import { verifySources } from "../src/git/verify.js";
import { handleHook } from "../src/hook/handle.js";
import { digest } from "../src/core/text.js";
import { caseVersion } from "../src/vault/case-version.js";
import { parseNote } from "../src/vault/markdown.js";
import { actorId, getSession } from "../src/state/session.js";
import { settings } from "../src/state/config.js";

const body = "# 公開手順\n## 次の一手\n承認者を確認する。\n";
const now = "2026-12-05T09:00:00+09:00";
function commit(repo: string) {
  git(repo, ["add", "--all"]);
  git(repo, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "test",
  ]);
}
function verified(
  id: string,
  refs: string[],
  blobs: string[],
  options: Record<string, unknown> = {},
) {
  return md(
    id,
    {
      memory_kind: "decision",
      memory_pin: true,
      memory_sources: refs,
      memory_verified_body: digest(body),
      memory_verified_at: now,
      memory_verified_blobs: blobs,
      ...options,
    },
    body,
  );
}
const release = verified(
  "n_release1",
  ["release.conf", "docs.md#本番公開"],
  ["release.conf@dc84d6e2fff1", "docs.md#本番公開@8c427ec324cc"],
);
const section = "## 本番公開\n検証環境だけ自動。\n";
describe("freshness and evidence", () => {
  it("checks exact fragments, modified and missing evidence, and refuses ambiguous or non-text sources", async () => {
    const x = await fixture(),
      svc = x.service(x.repo);
    x.write("条件.md", release);
    const file = join(x.repo, "release.conf"),
      docs = join(x.repo, "docs.md");
    const read = () => svc.read({ id: "n_release1" });
    writeFileSync(file, "approval=manual\r\n");
    writeFileSync(
      docs,
      ("~~~\n## 本番公開\n~~~\n" + section + "## 他\n連絡先変更\n").replaceAll("\n", "\r\n"),
    );
    expect(await read()).toMatchObject({ freshness: "fresh", warnings: [] });
    writeFileSync(file, "approval=manual\n# comment\n");
    expect(await read()).toMatchObject({
      freshness: "stale_modified",
      changed_sources: ["release.conf"],
    });
    writeFileSync(docs, "## 別名\n");
    expect(await read()).toMatchObject({
      freshness: "stale_missing",
      missing_sources: ["docs.md#本番公開"],
      changed_sources: ["release.conf"],
    });
    writeFileSync(docs, section + section);
    writeFileSync(file, Buffer.from([0, 1]));
    expect(await read()).toMatchObject({ freshness: null, missing_sources: [], warnings: [] });
    writeFileSync(file, "approval=manual\n");
    writeFileSync(docs, section);
    x.write("条件.md", release + "人の追記\n");
    expect(await read()).toMatchObject({
      freshness: null,
      unverified_reasons: ["body_unverified"],
    });
  });
  it("only reads relative text files in this project and never follows a linked folder", async () => {
    const x = await fixture({ "shared-read": true });
    const foreign = join(x.root, "private");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "a"), "value");
    symlinkSync(foreign, join(x.repo, "via"), process.platform === "win32" ? "junction" : "dir");
    for (const [i, path] of [
      "via/a",
      "../private/a",
      ".git/config",
      "https://example.invalid/",
      "user:report",
      "plain",
    ].entries()) {
      const id = "n_guard00" + i;
      const shared = i === 5;
      if (shared) writeFileSync(join(x.repo, path), "value");
      x.write(
        i + ".md",
        verified(id, [path], [path + "@" + digest("value")]),
        shared ? "Shared/Notes" : "Projects/kite/Notes",
      );
      expect(await x.service(x.repo).read({ id })).toMatchObject({
        freshness: null,
        missing_sources: [],
      });
    }
  });
  it("detects a same-branch commit, packed refs, an unstaged edit with restored mtime, and a subsequent recovery", async () => {
    const x = await fixture(),
      path = join(x.repo, "release.conf");
    x.write("条件.md", release);
    writeFileSync(path, "approval=manual\n");
    writeFileSync(join(x.repo, "docs.md"), section);
    commit(x.repo);
    const hook = (i: number) => handleHook(x.home, "antigravity", ag(x.repo, "公開", i));
    const before = inspect(x.repo);
    expect(await hook(0)).toContain("承認者を確認する。");
    expect(await hook(1)).toBe("");
    commit(x.repo);
    expect(sameHead(before)).toBe(false);
    expect(await hook(2)).toBe("");
    const after = inspect(x.repo);
    expect(getSession(settings(x.home), actorId("antigravity", "one"), Date.now())).toMatchObject({
      location: { commit: after.commit },
    });
    git(x.repo, ["pack-refs", "--all"]);
    expect(sameHead(after)).toBe(true);
    const stat = statSync(path);
    writeFileSync(path, "approval=double\n");
    utimesSync(path, stat.atime, stat.mtime);
    const alert = await hook(3);
    expect(alert).toContain("[STALE]");
    expect(alert).not.toContain("承認者を確認する。");
    expect(await hook(4)).toBe("");
    writeFileSync(path, "approval=manual\n");
    expect(await hook(5)).toContain("[RESOLVED]");
    rmSync(path);
    expect(await hook(6)).toContain("[STALE]");
  });
  it("ignores top-level search metadata only and propagates changes to cases or their code", async () => {
    const x = await fixture(),
      svc = x.service(x.repo);
    const path = join(x.repo, "fn.ts");
    writeFileSync(path, "one");
    const attrs =
      "memory_id: n_lesson01\nmemory_kind: lesson\nmemory_sources: [fn.ts]\nmemory_verified_blobs: [fn.ts@" +
      digest("one") +
      "]\nmemory_verified_body: " +
      digest("根拠\n") +
      "\n";
    const first = "---\n" + attrs + "owner:\n  tags: [x]\n---\n根拠\n";
    const second =
      "---\nmemory_id: n_lesson02\nmemory_kind: lesson\nmemory_sources: ['incident:two']\n---\n別事例\n";
    const cases = ["note:n_lesson01", "note:n_lesson02"];
    const rule = verified(
      "n_rule0000",
      cases,
      cases.map((c, i) => c + "@rev_" + digest(i ? second : first)),
      { memory_kind: "principle" },
    );
    const f = x.write("a.md", first);
    x.write("b.md", second);
    x.write("r.md", rule);
    const read = () => svc.read({ id: "n_rule0000" });
    expect(await read()).toMatchObject({ freshness: "fresh" });
    const tagged = first
      .replace("owner:", "tags: [a, b] # x\naliases:\n  - 名前\nowner:")
      .replaceAll("\n", "\r\n");
    writeFileSync(f, tagged);
    const note = await parseNote("Projects/kite", "a.md", tagged);
    if (typeof note === "string") throw Error(note);
    expect(await caseVersion(note)).toBe("rev_" + digest(first));
    expect(note.revision).not.toBe("rev_" + digest(first));
    expect(await read()).toMatchObject({ freshness: "fresh" });
    writeFileSync(f, tagged.replace("[x]", "[y]"));
    expect(await read()).toMatchObject({ freshness: "stale_modified" });
    writeFileSync(f, tagged);
    writeFileSync(path, "two");
    expect(await read()).toMatchObject({
      freshness: "stale_modified",
      changed_sources: ["note:n_lesson01 → fn.ts"],
    });
    rmSync(path);
    expect(await read()).toMatchObject({ freshness: "stale_missing" });
    writeFileSync(path, "one");
    writeFileSync(f, first.replace("owner:", "memory_status: review\nowner:"));
    expect(await read()).toMatchObject({ warnings: ["[REVIEW]", "[STALE]"] });
    writeFileSync(f, first.replace("owner:", "memory_kind: [broken\nowner:"));
    expect(await read()).toMatchObject({ freshness: null });
    rmSync(f);
    expect(await read()).toMatchObject({
      freshness: "stale_missing",
      missing_sources: ["note:n_lesson01"],
    });
  });
  it("requires the chosen local or remote baseline and HEAD to agree on just the relevant section", async () => {
    const x = await fixture(),
      svc = x.service(x.repo);
    const file = join(x.repo, "日本 語.md");
    writeFileSync(file, section + "## 他\nX\n");
    commit(x.repo);
    const remote = "refs/remotes/origin/main";
    git(x.repo, ["update-ref", remote, "HEAD"]);
    git(x.repo, ["checkout", "-q", "-b", "feature"]);
    writeFileSync(file, section + "## 他\nY\n");
    commit(x.repo);
    const source = "日本 語.md#本番公開";
    const check = (branch: string) => {
      const b = svc.resolver.resolve({}).binding;
      b.project.default_branch = branch;
      return verifySources(b, [source])?.get(source);
    };
    for (const branch of ["main", remote]) expect(check(branch)).toBe("8c427ec324cc");
    expect(() => check("absent")).toThrow();
    writeFileSync(file, section.replace("自動", "手動"));
    expect(() => check("main")).toThrow();
    commit(x.repo);
    expect(() => check(remote)).toThrow();
    writeFileSync(file, section);
    expect(() => check("main")).toThrow();
    git(x.repo, ["checkout", "-q", "--detach"]);
    expect(() => check("main")).toThrow();
    expect(readFileSync(file, "utf8")).toBe(section);
  });
  it("tolerates an obsolete review reason without showing it on active notes", async () => {
    const x = await fixture();
    const file = x.write(
      "手順.md",
      "---\nmemory_id: n_review00\nmemory_status: active\nmemory_review: 前回の保留\n---\n残す",
    );
    const original = readFileSync(file);
    expect(await x.service(x.repo).read({ id: "n_review00" })).toMatchObject({
      memory_status: "active",
      memory_review: null,
      warnings: [],
    });
    expect(readFileSync(file)).toEqual(original);
  });
});
