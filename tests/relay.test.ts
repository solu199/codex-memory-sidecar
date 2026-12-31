import { join } from "node:path";
import { it, expect } from "vitest";
import { clients, type Client } from "../src/core/protocol.js";
import { digest } from "../src/core/text.js";
import { handleHook } from "../src/hook/handle.js";
import { git } from "../src/git/run.js";
import { ag, context, fixture, start } from "./fixture.js";

it("reads the same human-edited note across all nine product pairs, keeping handles separate", async () => {
  const x = await fixture();
  const read = async (client: Client, sid: string, raw: string) => {
    const event = client === "antigravity" ? ag(x.repo, "返金", 0, sid) : start(x.repo, sid);
    const injection = await handleHook(x.home, client, event);
    expect(injection).toContain("tmp_0bd635ad");
    expect(injection).not.toContain("人が保存");
    const svc = x.service(x.repo, client, { claudeProject: x.repo, claudeSession: sid });
    const meta = { threadId: sid, "antigravity.google/conversation_id": sid };
    const ref = context(injection);
    const result = await svc.read({ id: "tmp_0bd635ad" }, meta);
    expect(result).toMatchObject({ context: ref, text: raw, revision: "rev_" + digest(raw) });
    return { svc, meta, ref };
  };
  for (const [i, from] of clients.entries())
    for (const [j, to] of clients.entries()) {
      const label = i + "-" + j;
      const before = "返金の注意点\r\n人が保存 " + label + " A\r\n";
      x.write("無題.md", before);
      const first = await read(from, "before" + label, before);
      const after = before.replace(" A", " B");
      x.write("無題.md", after);
      const files = x.snapshot();
      const second = await read(to, "after" + label, after);
      expect(second.ref).not.toBe(first.ref);
      await expect(second.svc.recall({ context: first.ref }, second.meta)).rejects.toMatchObject({
        status: "scope_unbound",
      });
      expect(x.snapshot()).toEqual(files);
    }
  expect(x.snapshot()).toHaveLength(1);
  expect(
    git(x.home, [
      "--git-dir=" + join(x.home, "vault.git"),
      "--work-tree=" + x.vault,
      "rev-list",
      "--count",
      "--all",
    ]),
  ).toBe("1");
}, 25_000);
