import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ag, context, fixture, md, start, submit } from "./fixture.js";
import { clients, type Client } from "../src/core/protocol.js";
import { handleHook } from "../src/hook/handle.js";
import { formatHook } from "../src/hook/format.js";
import { decodeHook } from "../src/clients/inputs.js";
import { settings } from "../src/state/config.js";
import { locate } from "../src/scope/binding.js";
import { newSession } from "../src/state/session.js";
import { parseNote } from "../src/vault/markdown.js";
import { digest } from "../src/core/text.js";
import { select } from "../src/core/select.js";

function content(client: Client, body: string) {
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(3000);
  const json = JSON.parse(body);
  if (client === "antigravity") {
    expect(json).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: expect.any(String) } }],
    });
    return String(json.injectSteps[0].systemMessage.systemMessage);
  }
  expect(json).toEqual({
    hookSpecificOutput: {
      hookEventName: expect.any(String),
      additionalContext: expect.any(String),
    },
  });
  return String(json.hookSpecificOutput.additionalContext);
}
describe("Hook delivery", () => {
  it.each(["codex", "claude-code"] as const)(
    "%s suppresses repeats and clears generations on both compaction triggers",
    async (client) => {
      const x = await fixture();
      x.write("無題.md", "再送時の課金を確認する。\n本文は表示しない");
      const hook = (input: unknown) => handleHook(x.home, client, input);
      const both = await Promise.all([hook(start(x.repo)), hook(start(x.repo))]);
      expect(both.filter(Boolean)).toHaveLength(1);
      const first = both.find(Boolean)!;
      const id = context(first);
      expect(content(client, first)).toContain("tmp_0bd635ad:〔仮題〕再送");
      expect(first).not.toContain("本文は表示しない");
      const top = await hook(submit(x.repo, "課金を確認"));
      expect(content(client, top)).toContain("[TOP]");
      expect(context(top)).toBe(id);
      expect(await hook(submit(x.repo, "課金を確認"))).toBe("");
      let previous = id;
      for (const trigger of ["manual", "auto"]) {
        expect(await hook({ ...start(x.repo), hook_event_name: "PreCompact", trigger })).toBe("");
        await expect(x.service(x.repo, client).recall({ context: previous })).rejects.toMatchObject(
          { status: "scope_unbound" },
        );
        const fresh = await hook(
          trigger === "manual" ? start(x.repo, "one", "compact") : submit(x.repo, "課金を確認"),
        );
        expect(fresh).toContain("tmp_0bd635ad");
        expect(context(fresh)).not.toBe(previous);
        previous = context(fresh);
      }
      expect(context(await hook(start(x.repo, "one", "resume")))).not.toBe(previous);
    },
    15_000,
  );
  it("uses strict protojson, detects edits during repeated invocations and renews the Antigravity context on resume", async () => {
    const x = await fixture();
    x.write("返品.md", "手順");
    x.write("再送.md", "条件");
    const hook = (input: unknown) => handleHook(x.home, "antigravity", input);
    const event = ag(x.repo, "返品を処理", 0);
    const first = await hook({ ...event, hookEventName: "SessionStart" });
    const text = content("antigravity", first);
    expect(text).toContain("[TOP]");
    expect(text).toContain("返品");
    expect(await hook(event)).toBe("");
    for (let i = 1; i <= 10; i++) expect(await hook({ ...event, invocationNum: i })).toBe("");
    expect(content("antigravity", await hook(ag(x.repo, "再送の確認", 11)))).toContain("再送");
    x.write("再送.md", "別の条件");
    expect(await hook(ag(x.repo, "再送の確認", 12))).toContain("[UPDATED]");
    expect(await hook(ag(x.repo, "再送の確認", 13))).toBe("");
    const next = await hook(ag(x.repo, "別の入力", 0));
    expect(next).not.toContain("返品");
    expect(context(next)).not.toBe(context(first));
    await expect(
      x.service(x.repo, "antigravity").recall({ context: context(first) }),
    ).rejects.toMatchObject({ status: "scope_unbound" });
    expect(await hook(ag(x.repo, "/compact", 0))).toBe("");
    expect(await hook(ag(x.repo, "新しい依頼", 0))).toContain("返品");
    for (const p of readdirSync(join(x.home, "sessions"))) {
      const state = readFileSync(join(x.home, "sessions", p), "utf8");
      expect(state).not.toMatch(/別の条件|再送の確認|新しい依頼|返品を処理/);
    }
  }, 15_000);
  it("updates on conflict creation, removal and time boundaries even when the prompt is unchanged", async () => {
    const x = await fixture();
    x.write(
      "実装.md",
      md("n_first000", { memory_topic: "deploy", memory_pin: true }, "## 次の一手\nそのまま公開"),
    );
    const hook = (num: number, t: number) =>
      handleHook(x.home, "antigravity", ag(x.repo, "確認", num), t);
    const now = Date.parse("2026-01-02T00:00:00Z");
    const original = await hook(0, now);
    expect(original).toContain("[PIN]");
    expect(original).not.toContain("そのまま公開");
    const file = x.write(
      "比較.md",
      md("n_second00", {
        memory_topic: "deploy",
        memory_from: "2026-01-02T00:00:01Z",
        memory_until: "2026-01-02T00:00:02Z",
      }),
    );
    expect(await hook(1, now + 500)).toBe("");
    const warning = await hook(2, now + 1000);
    expect(warning.match(/\[CONFLICT\]/g)).toHaveLength(2);
    const resolved = await hook(3, now + 2000);
    expect(resolved).toContain("[RESOLVED]");
    expect(resolved).toContain("[REMOVED] n_second00");
    rmSync(file);
    expect(await hook(4, now + 2500)).toBe("");
  });
  it("caps 100 simulated stale notices at three plus 97 for every host, even with JSON escapes", async () => {
    const x = await fixture();
    const notes = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const n = await parseNote(
          "Projects/kite",
          "記録" + i + ".md",
          md(
            "n_" + String(i).padStart(8, "0"),
            { memory_pin: i === 0 },
            "# 記録" + i + '\\"\\\\\n## 次の一手\n非表示',
          ),
        );
        if (typeof n === "string") throw Error(n);
        n.freshness = i % 2 ? "stale_modified" : "stale_missing";
        return n;
      }),
    );
    for (const client of clients) {
      const event = decodeHook(
        client,
        client === "antigravity" ? ag(x.repo, "確認", 0) : start(x.repo),
      )!;
      const session = newSession(locate(settings(x.home), client, x.repo), event.actor, 0);
      const got = content(client, formatHook(event, "kite", session, select(notes, 0)));
      expect(got.match(/\[STALE\]/g)).toHaveLength(3);
      expect(got).toContain("他97件");
      expect(got).toContain("残り0件");
      expect(got).not.toContain("非表示");
    }
  });
  it("keeps tied kinds visible and promotes a previously omitted warning only when relevant", async () => {
    const x = await fixture();
    for (let i = 0; i < 65; i++) {
      x.write(
        i + ".md",
        md(
          "n_" + String(i).padStart(8, "0"),
          { memory_kind: i === 64 ? "lesson" : "fact" },
          "# " + i + " 記録の題名".repeat(14),
        ),
      );
    }
    const first = await handleHook(x.home, "codex", start(x.repo));
    expect(first).toContain("n_00000064");
    expect(first).not.toContain("n_00000063");
    for (let i = 0; i < 65; i++)
      x.write(
        i + ".md",
        md(
          "n_" + String(i).padStart(8, "0"),
          { memory_status: "review", memory_review: "確認する" },
          "# " + i + " 記録の題名".repeat(14),
        ),
      );
    const notice = await handleHook(x.home, "codex", submit(x.repo, "未分類"));
    expect(notice).not.toContain("n_00000063");
    const extra = await handleHook(x.home, "codex", submit(x.repo, "n_00000063"));
    expect(extra).toContain("[REVIEW]");
    expect(extra).toContain("n_00000063");
    expect(await handleHook(x.home, "codex", submit(x.repo, "n_00000063"))).toBe("");
  });
  it("fits a complete multi-byte JSON envelope, keeps distinct tops and never emits a partial instruction", async () => {
    const x = await fixture();
    const body = "## 次の一手\n" + "確認".repeat(25);
    for (let i = 0; i < 98; i++)
      x.write(
        i + ".md",
        md(
          "n_" + String(i).padStart(8, "0"),
          {
            aliases: ["長い別名".repeat(8)],
            memory_topic: "topic-" + i,
            memory_verified_body: digest(body),
            memory_sources: ["src/a.ts"],
          },
          "# 動作確認" + i + ' 〔記録〕"\\🙂\n' + body,
        ),
      );
    for (const client of clients) {
      const raw = await handleHook(
        x.home,
        client,
        client === "antigravity" ? ag(x.repo, "動作確認", 0) : submit(x.repo, "動作確認"),
      );
      const msg = content(client, raw);
      expect(msg.match(/\[TOP\]/g)).toHaveLength(2);
      expect(msg).toContain("根拠未照合 98件");
      expect(msg).not.toContain("確認確認確認");
      const posted = msg.match(/n_\d{8}/g)!.length;
      expect(msg).toContain("残り" + (98 - posted) + "件");
      expect(msg).not.toContain("�");
    }
  });
});
