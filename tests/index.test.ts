import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bind } from "../src/cli/admin.js";
import { git } from "../src/git/run.js";
import { digest } from "../src/core/text.js";
import { catalogFor } from "../src/core/freshness.js";
import { select } from "../src/core/select.js";
import { hookCatalog } from "../src/hook/catalog.js";
import { handleHook } from "../src/hook/handle.js";
import { ag, fixture, md, start } from "./fixture.js";
import { commit } from "./writing.js";

describe("Disposable Hook index (T02, T03, T07, T12)", () => {
  it("never stores a body, refreshes same-sized human saves, periods, corruption and deletes; unbind clears it", async () => {
    const x = await fixture();
    const now = Date.now();
    const b = x.service(x.repo).resolver.resolve({}).binding;
    const id = "n_77778888";
    const raw = md(
      id,
      { owner_team: "管理側の独自情報", memory_until: new Date(now + 3000).toISOString() },
      "# 期間限定\n未公開の一文\n",
    );
    const file = x.write("当番.md", raw);
    const held = md(
      "n_77778889",
      { memory_status: "review", memory_review: "条件を確認する" },
      "# 要確認\n秘匿している本文",
    );
    x.write("未解決.md", held);
    for (let i = 0; i < 65; i++)
      x.write(i + ".md", md("n_" + String(i).padStart(8, "0"), {}, "# 検査 " + i + "\n資料"));
    const initial = await hookCatalog(b, now);
    const cache = join(x.home, "hook-index");
    const path = () => join(cache, readdirSync(cache)[0]);
    const index = readFileSync(path(), "utf8");
    expect(index).not.toContain("未公開の一文");
    expect(index).not.toContain("管理側の独自情報");
    expect(index).not.toContain("秘匿している本文");
    const warm = await hookCatalog(b, now + 1);
    const rank = (notes: typeof warm.notes, at: number) =>
      select(notes, at, { task: "当番 期間限定" }).map((c) => [
        c.note.id,
        c.order,
        c.note.revision,
        c.note.status,
        c.note.review,
      ]);
    expect(rank(warm.notes, now)).toEqual(rank(initial.notes, now));
    const date = statSync(file).mtime;
    writeFileSync(file, raw.replace("未公開", "確認済"));
    utimesSync(file, date, date);
    const changed = await hookCatalog(b, now + 2);
    expect(changed.notes.find((n) => n.id === id)?.body).toContain("確認済");
    expect(
      rank((await hookCatalog(b, now + 3000)).notes, now + 3000).some((c) => c[0] === id),
    ).toBe(false);
    writeFileSync(path(), readFileSync(path(), "utf8").replace("期間限定", "破損した題"));
    expect((await hookCatalog(b, now + 3100)).notes.find((n) => n.id === id)?.title).toBe(
      "期間限定",
    );
    writeFileSync(path(), "not JSON");
    await hookCatalog(b, now + 3200);
    expect(JSON.parse(readFileSync(path(), "utf8")).data.rows).toHaveLength(67);
    rmSync(file);
    expect((await hookCatalog(b, now + 3300)).notes.find((n) => n.id === id)).toBeUndefined();
    const cached = path();
    expect(existsSync(cached)).toBe(true);
    await bind("unbind", x.repo, x.config);
    expect(existsSync(cached)).toBe(false);
  }, 30000);
  it("keeps freshly generated and cached results equal; AG sees code changes and commits on main", async () => {
    const x = await fixture();
    const path = join(x.repo, "rule.txt"),
      raw = "approval 1\n";
    writeFileSync(path, raw);
    commit(x.repo, "rule.txt");
    const body = "# 判断\n承認者\n\n## 次の一手\n本番は1名で確認する。\n";
    const key = "n_00000000";
    x.write(
      "判断.md",
      md(
        key,
        {
          memory_kind: "fact",
          memory_pin: true,
          memory_sources: ["rule.txt"],
          memory_verified_body: digest(body),
          memory_verified_blobs: ["rule.txt@" + digest(raw)],
        },
        body,
      ),
    );
    for (let i = 1; i <= 65; i++)
      x.write(i + ".md", md("n_" + String(i).padStart(8, "0"), {}, "他の候補"));
    const run = (i: number) => handleHook(x.home, "antigravity", ag(x.repo, "判断", i));
    expect(await run(0)).toContain("本番は1名");
    expect(await run(1)).toBe("");
    const date = statSync(path).mtime;
    writeFileSync(path, "approval 2\n");
    // Deliberately restore the old mtime for the Hook check.
    utimesSync(path, date, date);
    const stale = await run(2);
    expect(stale).toContain("[STALE]");
    expect(stale).not.toContain("本番は1名");
    // Force Git to read the test change even when size and mtime match.
    git(x.repo, ["add", "--renormalize", "--", "rule.txt"]);
    commit(x.repo, "rule.txt");
    expect(git(x.repo, ["show", "HEAD:rule.txt"])).toBe("approval 2");
    expect(await run(3)).toBe("");
    const binding = x.service(x.repo, "antigravity").resolver.resolve({}).binding;
    const loc = join(x.home, "hook-index");
    expect(JSON.parse(readFileSync(join(loc, readdirSync(loc)[0]), "utf8")).data.commit).toBe(
      binding.location.commit,
    );
    const now = Date.now() + 61000;
    const index = await hookCatalog(binding, now);
    const normal = await catalogFor(binding, now);
    expect(index.notes.map((n) => n.freshness)).toEqual(normal.notes.map((n) => n.freshness));
    rmSync(path);
    expect((await hookCatalog(binding, now + 1)).notes.find((n) => n.id === key)?.freshness).toBe(
      "stale_missing",
    );
    expect(await handleHook(x.home, "codex", start(x.repo))).toContain("[STALE]");
  }, 30000);
});
