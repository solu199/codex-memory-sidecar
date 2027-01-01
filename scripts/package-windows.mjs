// Run via npm run package:windows on Windows x64 with a standard Node.js 26 installation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { log } from "node:console";

const root = resolve(import.meta.dirname, "..");
assert(
  process.platform === "win32" && process.arch === "x64" && process.versions.node.startsWith("26."),
  "Windows x64 + Node.js 26 required",
);
const framework = join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319");
const compiler = join(framework, "csc.exe"),
  license = join(dirname(process.execPath), "LICENSE");
assert(
  process.env.npm_execpath && existsSync(compiler) && existsSync(license),
  "Use npm with a full Node distribution and .NET Framework 4.8.",
);
const work = mkdtempSync(join(tmpdir(), "sidecar-build-"));
const output = join(root, "output", "windows");
const target = join(work, "Memory-Sidecar-Setup.exe");
const zip = join(work, "Memory-Sidecar-Windows-x64.zip");
const tar = join(process.env.SystemRoot, "System32/tar.exe");
const run = (exe, args) =>
  execFileSync(exe, args, {
    cwd: root,
    windowsHide: true,
    shell: false,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
const resource = (file, name) => "/resource:" + file + "," + name;
try {
  mkdirSync(output, { recursive: true });
  const archive = JSON.parse(
    run(process.execPath, [
      process.env.npm_execpath,
      "pack",
      "--ignore-scripts",
      "--offline",
      "--json",
      "--pack-destination",
      work,
    ]),
  )[0];
  const { dependencies, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const dep of Object.keys(dependencies))
    assert(archive.bundled.includes(dep), "Missing dependency: " + dep);
  const helper = join(work, "setup.mjs");
  await build({
    entryPoints: [join(root, "src/setup-windows.ts")],
    outfile: helper,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "node26",
    bundle: true,
    legalComments: "none",
  });
  const compressed = join(work, "node.gz");
  writeFileSync(compressed, gzipSync(readFileSync(process.execPath), { level: 6 }));
  const ui = join(root, "scripts/windows");
  assert(/^\d+\.\d+\.\d+$/.test(version) && version === archive.version);
  const metadata = join(work, "Version.cs");
  writeFileSync(
    metadata,
    [
      "using System.Reflection;",
      '[assembly: AssemblyProduct("Memory Sidecar")]',
      '[assembly: AssemblyTitle("Memory Sidecar Setup")]',
      '[assembly: AssemblyVersion("' + version + '.0")]',
      '[assembly: AssemblyFileVersion("' + version + '.0")]',
    ].join("\n"),
  );
  const args = [
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/codepage:65001",
    "/out:" + target,
    ...["PresentationCore", "PresentationFramework", "WindowsBase"].map(
      (name) => "/reference:" + join(framework, "WPF", name + ".dll"),
    ),
    "/reference:System.Xaml.dll",
    "/reference:System.Web.Extensions.dll",
    "/reference:System.Windows.Forms.dll",
    resource(join(ui, "Setup.xaml"), "view"),
    resource(compressed, "node.gz"),
    resource(license, "NODE-LICENSE"),
    resource(join(work, archive.filename), "package.tgz"),
    resource(helper, "setup.mjs"),
    metadata,
    join(ui, "Setup.cs"),
  ];
  try {
    run(compiler, args);
  } catch (e) {
    log(e.stdout);
    throw e;
  }
  const guide = "START-HERE.txt";
  writeFileSync(
    join(work, guide),
    "\uFEFF" + readFileSync(join(ui, guide), "utf8").replace(/\r?\n/g, "\r\n"),
  );
  // Include just these two files, even when the output folder has older builds.
  const files = [basename(target), guide];
  run(tar, ["--format=zip", "-cf", zip, "-C", work, ...files]);
  assert.deepEqual(run(tar, ["-tf", zip]).trim().split(/\r?\n/), files);
  for (const file of [target, zip]) copyFileSync(file, join(output, basename(file)));
  log("Windows x64 installer:", join(output, basename(target)));
  log("Release ZIP:", join(output, basename(zip)));
  log("SHA-256:", createHash("sha256").update(readFileSync(zip)).digest("hex"));
} finally {
  if (dirname(work) === resolve(tmpdir()) && basename(work).startsWith("sidecar-build-"))
    rmSync(work, { recursive: true, force: true });
}
