import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, devNull } from "node:os";
import { delimiter, dirname, join, isAbsolute, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { log } from "node:console";
import { corpus } from "./corpus.mjs";

const count = Number(process.argv[2] ?? 100),
  warmup = 5;
assert(Number.isSafeInteger(count) && count > 0 && count < 5001);
const dist = resolve(import.meta.dirname, "../dist");
const tmp = realpathSync.native(tmpdir()),
  root = mkdtempSync(join(tmp, "ms-speed-"));
const repo = join(root, "work tree"),
  vault = join(root, "vault"),
  home = join(root, "state");
const git = (process.env.PATH ?? "")
  .split(delimiter)
  .filter(isAbsolute)
  .map((p) => join(p, process.platform === "win32" ? "git.exe" : "git"))
  .find(existsSync);
assert(git);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(systemroot|comspec|windir|path|pathext|lang|systemdrive)$/i.test(k),
  ),
);
Object.assign(env, {
  HOME: root,
  USERPROFILE: root,
  TEMP: root,
  TMP: root,
  LOCALAPPDATA: root,
  APPDATA: root,
  CODEX_HOME: join(root, "codex"),
  CLAUDE_CONFIG_DIR: join(root, "claude"),
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CEILING_DIRECTORIES: root,
});
const base = { env, cwd: repo, shell: false, windowsHide: true };
function run(exe, args, input) {
  const res = spawnSync(exe, args, { ...base, encoding: "utf8", timeout: 20000, input });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}
function source(...args) {
  return run(git, ["-c", "core.quotepath=false", ...args]);
}
function cli(...args) {
  return run(process.execPath, [join(dist, "cli.js"), ...args, "--home", home, "--yes"]);
}
const hook = (client, input) =>
  run(
    process.execPath,
    [join(dist, "hook.js"), "--home", home, "--client", client],
    JSON.stringify(input),
  );
function stats(values) {
  const t = [...values].sort((a, b) => a - b);
  const round = (n) => Number(n.toFixed(2));
  const mid = Math.floor(t.length / 2);
  return {
    count: t.length,
    median: round(t.length % 2 ? t[mid] : (t[mid - 1] + t[mid]) / 2),
    p95: round(t[Math.ceil(0.95 * t.length) - 1]),
    max: round(t.at(-1)),
  };
}
const data = {},
  elapsed = {};
async function sample(key, operation, validate, prepare) {
  let maxBytes = 0;
  const times = [];
  for (let i = -warmup; i < count; i++) {
    prepare?.();
    const start = performance.now();
    const out = await operation(i);
    const ms = performance.now() - start;
    validate(out);
    if (i >= 0) {
      times.push(ms);
      maxBytes = Math.max(maxBytes, Buffer.byteLength(out));
    }
  }
  data[key] = { ...stats(times), maxBytes };
  elapsed[key] = times.map((n) => +n.toFixed(3));
}
async function mcp() {
  const child = spawn(
    process.execPath,
    [join(dist, "mcp.js"), "--client", "codex", "--home", home, "--read-only"],
    { ...base, stdio: ["pipe", "pipe", "inherit"] },
  );
  const closed = once(child, "close");
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (method, params, id) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  let seq = 0;
  async function rpc(method, params) {
    const id = ++seq;
    send(method, params, id);
    for (;;) {
      const { value, done } = await reader.next();
      assert(!done);
      const msg = JSON.parse(value);
      if (msg.id === undefined) continue;
      assert.equal(msg.id, id);
      assert(!msg.error);
      return msg.result;
    }
  }
  try {
    await rpc("initialize", {
      clientInfo: { name: "bench", version: "1" },
      capabilities: {},
      protocolVersion: "2025-11-25",
    });
    send("notifications/initialized", {});
    assert.equal((await rpc("tools/list", {})).tools.length, 3);
    await sample(
      "warm_recall",
      async () => {
        const out = await rpc("tools/call", { name: "memory_recall", arguments: {} });
        assert(!out.isError);
        return out.content[0].text;
      },
      (out) => {
        const page = JSON.parse(out);
        assert.equal(page.items.length + page.remaining, 200);
        assert(page.items.every((n) => n.freshness === "fresh"));
        assert(Buffer.byteLength(out) <= 16384);
      },
    );
  } finally {
    child.stdin.end();
    await closed;
  }
}
try {
  mkdirSync(repo);
  source("init", "-q", "--initial-branch=main");
  source(
    "-c",
    "user.name=Bench",
    "-c",
    "user.email=bench@localhost",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "start",
  );
  cli("setup", "--vault", vault);
  cli("bind", repo, "--project", "bench");
  const dimensions = corpus(repo, join(vault, "Projects/bench/Notes"));
  source("add", "--", "rules");
  source(
    "-c",
    "user.name=Bench",
    "-c",
    "user.email=bench@localhost",
    "commit",
    "--quiet",
    "-m",
    "rules",
  );
  const verify = (out) => {
    assert(Buffer.byteLength(out) <= 3000 && /ctx_[0-9a-f]{12}/.test(out) && out.includes("n_"));
    JSON.parse(out);
  };
  // Exercise both ends of the first-run path on the same corpus. Only
  // discard the projection created in this invocation's own scratch area.
  const startup = (i, cwd) =>
    hook("codex", {
      hook_event_name: "SessionStart",
      session_id: "probe" + i,
      cwd,
      source: "startup",
    });
  const other = join(root, "unregistered");
  mkdirSync(other);
  await sample(
    "unregistered",
    (i) => startup(i, other),
    (out) => assert.equal(out, ""),
  );
  const index = join(home, "hook-index");
  await sample(
    "cold_catalog",
    (i) => startup(i, repo),
    verify,
    () => {
      if (!existsSync(index)) return;
      assert.equal(realpathSync.native(index), index);
      rmSync(index, { recursive: true, force: true, maxRetries: 5 });
    },
  );
  for (const client of ["codex", "claude-code", "antigravity"]) {
    await sample(
      client + "_start",
      (i) =>
        hook(
          client,
          client === "antigravity"
            ? {
                hookEventName: "SessionStart",
                conversationId: "s" + i,
                cwd: repo,
                workspacePaths: [repo],
              }
            : {
                hook_event_name: "SessionStart",
                session_id: "s" + i,
                cwd: repo,
                source: "startup",
              },
        ),
      verify,
    );
  }
  const ag = (i) =>
    hook("antigravity", {
      hookEventName: "PreInvocation",
      conversationId: "repeat",
      invocationNum: i,
      cwd: repo,
      workspacePaths: [repo],
      lastUserInput: "配信の条件を確認",
    });
  verify(ag(0));
  await sample(
    "ag_silent",
    (i) => ag(i + warmup + 1),
    (out) => assert.equal(out, ""),
  );
  await sample(
    "codex_prompt",
    (i) =>
      hook("codex", {
        hook_event_name: "UserPromptSubmit",
        session_id: "p" + i,
        cwd: repo,
        prompt: "配信の条件を確認",
      }),
    verify,
  );
  await mcp();
  log(
    JSON.stringify(
      {
        platform: process.platform,
        node: process.version,
        git: source("--version").trim(),
        warmup,
        dimensions,
        ms: data,
        ...(process.argv.includes("--samples") ? { elapsed } : {}),
      },
      null,
      2,
    ),
  );
} finally {
  if (
    dirname(root) === tmp &&
    realpathSync.native(root) === root &&
    root.startsWith(join(tmp, "ms-speed-"))
  )
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
