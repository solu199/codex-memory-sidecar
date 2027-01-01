import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach } from "vitest";
import { setup, bind, type Options } from "../src/cli/admin.js";
import { git } from "../src/git/run.js";
import { directory } from "../src/scope/path.js";
import type { Client } from "../src/core/protocol.js";
import { ReadService } from "../src/mcp/reads.js";
import { Resolver, type Origin } from "../src/scope/resolve.js";

const sandboxes = new Set<string>();
afterEach(() => {
  for (const path of sandboxes)
    rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  sandboxes.clear();
});
export const dist = resolve(import.meta.dirname, "../dist");
export function workspace() {
  const root = directory(mkdtempSync(join(tmpdir(), "ms-")));
  sandboxes.add(root);
  const home = join(root, "state dir");
  const vault = join(root, "専用 保管庫");
  function project(name = "案件 & (A)") {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    git(path, ["init", "--quiet", "--initial-branch=main"]);
    git(path, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "Synthetic",
    ]);
    return directory(path);
  }
  function write(name: string, text: string | Buffer, scope = "Projects/kite/Notes") {
    const path = join(vault, scope, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }
  function snapshot() {
    const files = readdirSync(vault, { recursive: true, withFileTypes: true }).filter((f) =>
      f.isFile(),
    );
    return files
      .map((f) => join(f.parentPath, f.name))
      .sort()
      .map((path) => [path, readFileSync(path).toString("base64")]);
  }
  function cli(...args: string[]) {
    const result = spawnSync(process.execPath, [join(dist, "cli.js"), ...args, "--home", home], {
      cwd: root,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    return { code: result.status, info: JSON.parse(result.stdout || result.stderr) };
  }
  function service(cwd: string, client: Client = "codex", opts: Partial<Origin> = {}) {
    return new ReadService(new Resolver(home, client, { cwd, ...opts }));
  }
  return { home, vault, root, project, write, snapshot, cli, service };
}
export async function fixture(options: Partial<Options> = {}) {
  const lab = workspace();
  const repo = lab.project();
  const config = { home: lab.home, yes: true, project: "kite", ...options };
  await setup({ home: lab.home, vault: lab.vault, yes: true }, dist);
  await bind("bind", repo, config);
  return { ...lab, repo, config };
}
export function md(id: string, attrs: Record<string, unknown> = {}, body = "原文") {
  return "---\n" + JSON.stringify({ memory_id: id, ...attrs }) + "\n---\n" + body;
}
export function start(cwd: string, id = "one", source = "startup") {
  return { hook_event_name: "SessionStart", session_id: id, source, cwd };
}
export function submit(cwd: string, prompt = "請求", id = "one") {
  return { hook_event_name: "UserPromptSubmit", session_id: id, prompt, cwd };
}
export function ag(cwd: string, lastUserInput: string, invocationNum: number, id = "one") {
  return {
    hookEventName: "PreInvocation",
    conversationId: id,
    cwd,
    workspacePaths: [cwd],
    lastUserInput,
    invocationNum,
  };
}
export function context(body: string) {
  const id = body.match(/ctx_[0-9a-f]{12}/)?.[0];
  if (!id) throw Error("No context");
  return id;
}
