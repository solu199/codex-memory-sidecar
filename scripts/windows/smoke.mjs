// Verify the actual release ZIP offline. Only the temporary profile is visible
// to the installer. Never use the CI runner's personal client configuration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { gunzipSync } from "node:zlib";

assert.equal(process.platform, "win32");
const zip = resolve(import.meta.dirname, "../../output/windows/Memory-Sidecar-Windows-x64.zip");
const root = mkdtempSync(join(tmpdir(), "ms-windows-"));
const stage = join(root, "payload");
const profile = join(root, "Demo User");
const project = join(root, "Demo & Git");
const sys = join(process.env.SystemRoot, "System32");
const git = execFileSync(join(sys, "where.exe"), ["git.exe"], {
  encoding: "utf8",
  shell: false,
}).split(/\r?\n/)[0];
const env = {
  SystemRoot: process.env.SystemRoot,
  windir: process.env.SystemRoot,
  PATH: [sys, dirname(git)].join(";"),
  USERPROFILE: profile,
  HOME: profile,
  LOCALAPPDATA: join(profile, "local"),
  APPDATA: join(profile, "roaming"),
  TEMP: root,
  TMP: root,
  GIT_CONFIG_GLOBAL: "NUL",
  GIT_CONFIG_NOSYSTEM: "1",
};
const tempNode = join(stage, "node.exe");
const request = {
  clients: ["codex", "claude-code", "antigravity"],
  folder: project,
  obsidian: true,
};
const options = { cwd: stage, env, encoding: "utf8", windowsHide: true, shell: false };
function callSetup(extra = {}, data = request) {
  return JSON.parse(
    execFileSync(tempNode, ["package/setup.mjs"], {
      ...options,
      env: { ...env, ...extra },
      input: JSON.stringify(data),
    }),
  );
}
try {
  mkdirSync(profile);
  mkdirSync(stage);
  mkdirSync(project);
  const tar = join(sys, "tar.exe");
  execFileSync(tar, ["-xf", zip], options);
  const read = String.raw`
    $ErrorActionPreference = 'Stop'
    $a = [Reflection.Assembly]::LoadFile((Join-Path $PWD 'Memory-Sidecar-Setup.exe'))
    $app = [Activator]::CreateInstance($a.GetType('Setup', $true))
    if (!$app.View.FindName('Next')) { throw 'Missing setup form' }
    foreach ($name in 'node.gz','package.tgz','setup.mjs','NODE-LICENSE') {
      $resource = $a.GetManifestResourceStream($name)
      $to = [IO.File]::Create((Join-Path $PWD $name))
      try { $resource.CopyTo($to) } finally { $to.Dispose(); $resource.Dispose() }
    }
  `;
  execFileSync(
    join(sys, "WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-STA", "-Command", read],
    options,
  );
  execFileSync(tar, ["-xf", "package.tgz"], options);
  writeFileSync(tempNode, gunzipSync(readFileSync(join(stage, "node.gz"))));
  writeFileSync(join(stage, "package/setup.mjs"), readFileSync(join(stage, "setup.mjs")));
  const runGit = (...args) =>
    execFileSync(git, ["-c", "core.quotepath=false", "-C", project, ...args], options);
  runGit("init", "-q", "--initial-branch=main");
  runGit(
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=demo@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  for (const key of ["MEMORY_SIDECAR_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR"]) {
    assert.throws(
      () => callSetup({ [key]: "relative-dir" }),
      (e) => JSON.parse(e.stdout).status === "error",
    );
  }
  const plan = callSetup();
  assert.equal(plan.status, "preview");
  assert.equal(plan.products.length, 3);
  assert(!existsSync(plan.home) && !existsSync(plan.program) && !existsSync(plan.vault));
  for (const path of [plan.home, plan.program, plan.vault, plan.executable, ...plan.files])
    assert(resolve(path).startsWith(realpathSync.native(profile) + "\\"));
  assert.equal(callSetup({}, { ...request, confirm: plan.stamp }).status, "applied");
  assert.equal(callSetup().changed, false);
  const cli = join(plan.program, "dist/cli.js");
  const info = JSON.parse(
    execFileSync(plan.executable, [cli, "doctor", project, "--profile", profile], options),
  );
  assert.equal(info.status, "ok");
  assert.deepEqual(
    info.clients.map((c) => c.profile.registered_hooks),
    [3, 3, 2],
  );
  assert(info.clients.every((c) => c.profile.tools.length === 3 && c.profile.skills === 5));
  assert.equal(runGit("status", "--porcelain"), "");
  // A missing MCP subpath must be noticed before changing access rights.
  const stdio = join(plan.program, "node_modules/@modelcontextprotocol/server/dist/stdio.mjs");
  assert(existsSync(stdio));
  rmSync(stdio);
  assert.throws(
    () => callSetup({}, { ...request, write: true }),
    (e) => JSON.parse(e.stdout).status === "error",
  );
  process.stdout.write(
    "Verified Windows ZIP, WPF, bundled runtime, three clients and repeat setup.\n",
  );
} finally {
  if (dirname(root) === resolve(tmpdir()) && basename(root).startsWith("ms-windows-"))
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
