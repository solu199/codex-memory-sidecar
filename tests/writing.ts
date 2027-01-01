import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { Options } from "../src/cli/admin.js";
import { git } from "../src/git/run.js";
import { vaultGit } from "../src/git/vault.js";
import { ApplyService } from "../src/mcp/apply.js";
import { settings } from "../src/state/config.js";
import { fixture } from "./fixture.js";

export function commit(tree: string, ...files: string[]) {
  git(tree, ["add", "--", ...files]);
  git(tree, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=tests@example.invalid",
    "commit",
    "-qm",
    "fixture",
  ]);
}
export async function writing(options: Partial<Options> = {}) {
  const x = await fixture(options);
  const s = settings(x.home);
  const vgit = (...args: string[]) => vaultGit(s.config, args);
  const reader = x.service(x.repo),
    writer = new ApplyService(reader);
  const { context } = await reader.recall({});
  const apply = (input: object, now?: number) => writer.apply({ context, ...input }, {}, now);
  async function read(id: string, now?: number) {
    const result = await reader.read({ context, id, purpose: "curation" }, {}, now);
    expect(result.status).toBe("ok");
    if (!("text" in result)) throw Error("Test note too large");
    return result;
  }
  async function target(id: string) {
    const n = await read(id);
    return { context, id: n.id, revision: n.revision };
  }
  function code(file = "release.md", text = "# 本番\n承認は1人\n") {
    writeFileSync(join(x.repo, file), text);
    commit(x.repo, file);
  }
  return { ...x, s, vgit, reader, writer, context, apply, read, target, code };
}
export const replace = (before: string, after: string) => ({ op: "replace", before, after });
export const create = (title: string, body = "決めたこと") => ({
  action: "create",
  title,
  body,
  kind: "preference",
  reason: "本人の希望",
});
