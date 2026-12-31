import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { dist, fixture, workspace, start, ag, md } from "./fixture.js";
import type { Client } from "../src/core/protocol.js";

function probe(home: string, cwd: string, client: Client, input: unknown, throughCli = false) {
  const cmd = throughCli ? [join(dist, "cli.js"), "hook"] : [join(dist, "hook.js")];
  const init = pathToFileURL(join(import.meta.dirname, "trace.mjs")).href;
  const result = spawnSync(
    process.execPath,
    ["--import", init, ...cmd, "--client", client, "--home", home],
    {
      shell: false,
      windowsHide: true,
      cwd,
      encoding: "utf8",
      timeout: 8_000,
      env: {
        ...process.env,
        GIT_DIR: join(cwd, "not-a-repo"),
        GIT_INDEX_FILE: join(cwd, "no-index"),
      },
      input: typeof input === "string" ? input : JSON.stringify(input),
    },
  );
  expect(result.status, result.stderr).toBe(0);
  const trace = JSON.parse(result.stderr);
  return { output: result.stdout, ...trace } as {
    output: string;
    packages: string[];
    markdown: number;
    git: unknown[];
  };
}
const zero = { output: "", packages: [], markdown: 0, git: [] };
const single = [{ absolute: true, shell: false, quote: true, batch: true }];
describe("cold Hook entry", () => {
  it("fails silently with no external imports, process launches or Markdown reads for early exits", () => {
    const x = workspace();
    const run = (data: unknown) => probe(x.home, x.root, "codex", data);
    expect(run("invalid")).toEqual(zero);
    expect(run({ hook_event_name: "Unrelated" })).toEqual(zero);
    expect(run(start(x.root))).toEqual(zero);
    expect(x.cli("setup", "--vault", x.vault, "--yes").code).toBe(0);
    expect(run(start(x.project()))).toEqual(zero);
  });
  it("uses a single Git call and a light parser only for the frontmatter case", async () => {
    const x = await fixture();
    x.write("無題.md", "再送する");
    const run = (payload: unknown) => probe(x.home, x.root, "codex", payload);
    expect(run(start(x.root))).toEqual(zero);
    const unregistered = run(start(x.project("other")));
    expect(unregistered).toEqual({ ...zero, git: single });
    const first = run(start(x.repo));
    expect(first).toMatchObject({ packages: [], markdown: 1, git: single });
    expect(first.output).toContain("〔仮題〕再送する");
    x.write("講義.md", md("n_aaa00000", { tags: ["配布"] }));
    const second = run(start(x.repo, "two"));
    expect(second).toMatchObject({ packages: ["js-yaml"], markdown: 2, git: single });
    expect(second.output).toContain("講義");
    const compact = run({
      hook_event_name: "PreCompact",
      session_id: "two",
      cwd: x.repo,
      trigger: "manual",
    });
    expect(compact).toEqual(zero);
    const via = probe(x.home, x.root, "codex", start(x.repo, "three"), true);
    expect(via.git).toEqual(single);
    expect(via.output).toContain("講義");
  }, 15_000);
  it("avoids both Git and body reads on ten consecutive unchanged Antigravity steps", async () => {
    const x = await fixture();
    x.write("原文.md", md("n_aaa00000", { tags: ["配布"] }));
    const invoke = (i: number) => probe(x.home, x.root, "antigravity", ag(x.repo, "再送", i));
    expect(invoke(0)).toMatchObject({ markdown: 1, git: single, packages: ["js-yaml"] });
    for (let i = 1; i <= 10; i++) expect(invoke(i)).toEqual(zero);
    x.write("原文.md", md("n_aaa00000", { tags: ["配布"] }, "手順の更新"));
    expect(invoke(11)).toMatchObject({
      markdown: 1,
      git: single,
      output: expect.stringContaining("[UPDATED]"),
    });
  }, 15_000);
});
