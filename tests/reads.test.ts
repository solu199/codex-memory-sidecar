import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, md, context, start, submit } from "./fixture.js";
import { handleHook } from "../src/hook/handle.js";
import { schemas } from "../src/mcp/schema.js";
import { digest } from "../src/core/text.js";
import { settings } from "../src/state/config.js";
import { actorId, getSession } from "../src/state/session.js";

describe("Obsidian to MCP", () => {
  it("reads plain UTF-8 bytes, notices same-size/time saves, and never assigns IDs or commits", async () => {
    const x = await fixture();
    const service = x.service(x.repo);
    const hook = (input: unknown) => handleHook(x.home, "codex", input);
    const empty = await hook(start(x.repo));
    const ref = context(empty);
    expect(await service.recall({ context: ref })).toMatchObject({
      status: "no_match",
      context: ref,
    });
    const original = "返金の再送前に番号を照合する\r\n\r\n控えは注文側。\r\n";
    const path = x.write("無題.md", original);
    const file = statSync(path);
    const line = await hook(submit(x.repo, "返金の再送前"));
    expect(line).toContain("〔仮題〕返金");
    expect(line).not.toContain("注文側");
    const id = "tmp_0bd635ad";
    const read = await service.read({ id, context: ref });
    expect(read).toMatchObject({
      status: "ok",
      text: original,
      revision: "rev_" + digest(original),
      kind: null,
      freshness: null,
    });
    const updated = original.replace("注文", "請求");
    writeFileSync(path, updated);
    utimesSync(path, file.atime, file.mtime);
    expect((await service.search({ query: "請求側", refresh: true })).items[0].id).toBe(id);
    await expect(service.read({ id, revision: read.revision })).rejects.toMatchObject({
      status: "changed",
    });
    const notice = await hook(submit(x.repo, "返金の再送前"));
    expect(notice).toContain("[UPDATED]");
    expect(await hook(submit(x.repo, "返金の再送前"))).toBe("");
    expect(await service.read({ id })).toMatchObject({ text: updated });
    expect(readFileSync(path).equals(Buffer.from(updated))).toBe(true);
    renameSync(path, join(x.vault, "Projects/kite/Notes/返金.md"));
    await expect(service.read({ id })).rejects.toMatchObject({ status: "not_available" });
    const next = await hook(submit(x.repo, "返金の再送前"));
    expect(next).toContain("[REMOVED] " + id);
    expect((await service.recall({})).items[0].id).not.toBe(id);
    expect(x.snapshot()).toHaveLength(1);
  });
  it("filters scopes, symlinks, duplicate IDs, broken UTF-8, secrets and non-notes", async () => {
    const x = await fixture({ "shared-read": true });
    const foreign = x.write("private.md", "private", "Projects/other/Notes");
    const dir = join(x.vault, "Projects/kite/Notes");
    mkdirSync(dir, { recursive: true });
    symlinkSync(
      join(x.vault, "Projects/other/Notes"),
      join(dir, "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    linkSync(foreign, join(dir, "hard.md"));
    for (const folder of ["Archive", "Changes", "Handoffs"])
      x.write("log.md", "log", "Projects/kite/" + folder);
    x.write("tmp.txt", "text");
    x.write("invalid.md", Buffer.from([0x80]));
    x.write("a.md", md("n_same0000"));
    x.write("b.md", md("n_same0000"));
    x.write("bad.md", "---\nmemory_id: [\n---\n壊れた");
    x.write("secret.md", "EXAMPLE_TOKEN=" + "example".repeat(3));
    x.write("draft.md", md("n_draft000", { memory_status: "draft" }));
    x.write("手書き/sub.md", "文章");
    x.write("共有.md", "本文", "Shared/Notes");
    const svc = x.service(x.repo);
    const page = await svc.recall({});
    expect(page.items.map((x) => x.title)).toEqual(["sub", "共有"]);
    expect(page.skipped).toEqual({ invalid: 2, duplicate: 2, sensitive: 1, unreadable: 1 });
    expect(JSON.stringify(page)).not.toContain("private");
    await expect(svc.read({ id: "n_same0000", purpose: "curation" })).rejects.toMatchObject({
      status: "not_available",
    });
  });
  it("reads a path and one reference, including reviews and exceptions, without opening a code file", async () => {
    const x = await fixture();
    const raw = md(
      "n_case0000",
      { memory_kind: "lesson", memory_sources: ["src/missing.ts#対象"] },
      "# 再送の事例\n## 例外\n対象外\n## 次\n確認",
    );
    x.write("A.md", raw);
    x.write(
      "B.md",
      md(
        "n_rule0000",
        { memory_kind: "principle", memory_sources: ["note:n_case0000"] },
        "# 原則\n別の条件",
      ),
    );
    x.write("C.md", md("n_more0000", { memory_sources: ["note:n_rule0000"] }));
    x.write(
      "D.md",
      md("n_wait0000", {
        memory_status: "review",
        memory_review: "要確認 src/missing.ts 次は実機で照合",
      }),
    );
    x.write("E.md", md("n_else0000", {}, "別のメモ"));
    const service = x.service(x.repo);
    const page = await service.recall({ paths: ["src/missing.ts"] });
    expect(page.items.map((i) => i.id)).toEqual(["n_case0000", "n_wait0000", "n_rule0000"]);
    expect((await service.recall({ paths: ["src/not-found.ts"] })).status).toBe("no_match");
    expect(
      (await service.recall({ paths: ["src/not-found.ts"], task: "再送の事例" })).items.map(
        (i) => i.id,
      ),
    ).toEqual(["n_case0000", "n_rule0000"]);
    expect((await service.search({ query: "再送の事例" })).items.map((i) => i.id)).toEqual([
      "n_case0000",
    ]);
    expect((await service.search({ mode: "stale" })).items.map((i) => i.checks)).toEqual([
      ["unverified"],
      ["unverified"],
      ["unverified"],
      ["review"],
    ]);
    const ref = page.context;
    const r = await service.read({ id: "n_case0000", context: ref });
    expect(r).toMatchObject({
      text: raw,
      exceptions: "## 例外\n対象外\n",
      related: [{ id: "n_rule0000", title: "原則" }],
    });
    expect(await service.read({ id: "n_wait0000", context: ref })).toMatchObject({
      memory_status: "review",
      warnings: ["[REVIEW]"],
      memory_review: "要確認 src/missing.ts 次は実機で照合",
    });
    await service.read({ id: "n_rule0000", context: ref });
    const scope = service.resolver.resolve({ context: ref });
    expect(service.reads.get(scope, "n_rule0000", Date.now())).toMatchObject({
      complete: true,
      dependencies: [{ id: "n_case0000", text: raw }],
    });
    expect(
      service.reads.get(service.resolver.resolve({}), "n_rule0000", Date.now()),
    ).toBeUndefined();
  });
  it("reports normalized conflicts and periods separately and never resolves unclassified prose by inference", async () => {
    const x = await fixture();
    const svc = x.service(x.repo);
    x.write(
      "A.md",
      md(
        "n_00000001",
        { memory_kind: "decision", memory_topic: "deploy" },
        "# ＡＢＣ 本番\n初期設定",
      ),
    );
    x.write("B.md", md("n_00000002", {}, "# abc  本番\n結果"));
    x.write(
      "C.md",
      md("n_00000003", { memory_topic: "deploy", memory_until: "2000-01-01T00:00:00Z" }, "以前"),
    );
    x.write("D.md", md("n_00000004", { memory_from: "2500-01-01T00:00:00Z" }));
    x.write("E.md", "ＡＢＣ 本番は見送った。");
    x.write("共通.md", "共有", "Shared/Notes");
    expect((await svc.search({ mode: "conflicts" })).items.map((x) => x.id)).toEqual([
      "n_00000001",
      "n_00000002",
    ]);
    expect((await svc.search({ mode: "conflicts", kind: "decision" })).items[0].conflicts).toEqual([
      "n_00000002",
    ]);
    expect((await svc.search({ mode: "inventory" })).items.map((x) => x.period)).toEqual([
      undefined,
      undefined,
      "expired",
      "future",
      undefined,
    ]);
    await expect(svc.read({ id: "n_00000003" })).rejects.toMatchObject({ status: "not_available" });
    expect(await svc.read({ id: "n_00000003", purpose: "curation" })).toMatchObject({
      in_period: false,
    });
    await expect(svc.search({})).rejects.toMatchObject({ status: "rejected" });
    expect((await svc.search({ query: "見送った" })).items[0].title).toBe("E");
    expect((await svc.search({ query: "共有" })).status).toBe("no_match");
  });
  it("uses case-sensitive ATX sections, keeps CRLF, caps large reads and rejects an ambiguous heading", async () => {
    const x = await fixture();
    x.write(
      "ex.md",
      md(
        "n_00000001",
        {},
        "# タイトル\r\n## 重複\r\n## 重複\r\n## 手順\r\n本文\r\n### 補足\r\n条件\r\n## 参考\r\n" +
          "あ".repeat(25000),
      ),
    );
    const svc = x.service(x.repo),
      id = "n_00000001";
    const large = await svc.read({ id });
    expect(large).toMatchObject({
      status: "too_large",
      headings: ["タイトル", "重複", "重複", "手順", "補足", "参考"],
    });
    await expect(svc.read({ id, section: "重複" })).rejects.toMatchObject({
      status: "not_available",
    });
    const read = await svc.read({ id, section: "手順", revision: large.revision });
    expect(read).toMatchObject({ text: "## 手順\r\n本文\r\n### 補足\r\n条件\r\n" });
    expect(
      svc.reads.get(svc.resolver.resolve({ context: read.context }), id, Date.now())?.complete,
    ).toBe(false);
  });
  it("keeps the oversized-note response below the JSON byte limit even with escaped headings", async () => {
    const x = await fixture();
    x.write("escaped.md", md("n_00000001", {}, ("## " + "\u0001".repeat(192) + "\n").repeat(68)));
    const result = await x.service(x.repo).read({ id: "n_00000001" });
    expect(result).toMatchObject({ status: "too_large", remaining: 4 });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(65_536);
  });
  it("pages across hundreds of escaped titles and notices an edit to a read outside the Hook", async () => {
    const x = await fixture();
    for (let i = 0; i < 307; i++)
      x.write(i + ".md", '# 記録「"\\\\」' + i + "あ".repeat(32) + "\n検索対象");
    const first = await handleHook(x.home, "codex", start(x.repo));
    const ref = context(first);
    const svc = x.service(x.repo),
      found: string[] = [];
    let cursor: string | undefined;
    const initial = await svc.recall({ context: ref });
    expect(initial.status).toBe("partial");
    do {
      const list = await svc.recall({ context: ref, cursor });
      expect(Buffer.byteLength(JSON.stringify(list))).toBeLessThanOrEqual(16_384);
      expect(list.items.length).toBeLessThanOrEqual(300);
      found.push(...list.items.map((i) => i.id));
      cursor = list.cursor;
      expect(list.remaining).toBe(307 - found.length);
    } while (cursor);
    expect(new Set(found).size).toBe(307);
    const page = await svc.search({ mode: "inventory" });
    expect(page.items.length).toBe(5);
    await expect(
      svc.search({ mode: "inventory", limit: 10, cursor: page.cursor }),
    ).rejects.toMatchObject({ status: "changed" });
    await expect(svc.recall({ cursor: initial.cursor, task: "追加" })).rejects.toMatchObject({
      status: "changed",
    });
    const id = found.at(-1)!;
    expect(first).not.toContain(id);
    const read = await svc.read({ id, context: ref });
    if (!("path" in read)) throw Error("No note");
    writeFileSync(join(x.vault, read.path), "新しい原文");
    await expect(svc.recall({ cursor: initial.cursor })).rejects.toMatchObject({
      status: "changed",
    });
    const changed = await handleHook(x.home, "codex", submit(x.repo, "無関係"));
    expect(changed).toContain("[UPDATED] " + id);
    const state = getSession(settings(x.home), actorId("codex", "one"), Date.now());
    expect(JSON.stringify(state)).not.toContain("新しい原文");
  }, 25_000);
  it("strictly validates paths, ids and limits before the service", () => {
    for (const bad of ["../x", "x\\y", "/a", "C:/x", "bad#section", "a//b", "a/./b"]) {
      expect(schemas.memory_recall.safeParse({ paths: [bad] }).success).toBe(false);
    }
    expect(schemas.memory_recall.safeParse({ paths: Array(6).fill("x") }).success).toBe(false);
    expect(schemas.memory_search.safeParse({ mode: "inventory", limit: 11 }).success).toBe(false);
    expect(schemas.memory_read.safeParse({ id: "../notes" }).success).toBe(false);
    expect(schemas.memory_read.safeParse({ id: "n_12345678", ensure_id: true }).success).toBe(
      false,
    );
  });
});
