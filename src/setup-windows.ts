// Private stdio bridge for the packaged Windows installer. No HTTP listener.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { wizard, type Selection } from "./cli/wizard.js";
import { skillNames } from "./cli/profiles.js";
import { ensure, Fault } from "./core/protocol.js";
import { localAbsolute, plannedDir, real, slash } from "./scope/path.js";
import { stateHome } from "./state/config.js";

const source = import.meta.dirname;
const staging = dirname(source);
const sameFile = (a: string, b: string) => existsSync(a) && readFileSync(a).equals(readFileSync(b));
function installedRuntime(program: string) {
  const runtime = join(program, "runtime", "node.exe");
  if (!existsSync(program)) return runtime;
  for (const part of [
    "package.json",
    "dist/cli.js",
    "dist/hook.js",
    "dist/mcp.js",
    ...skillNames.map((n) => "skills/" + n + "/SKILL.md"),
  ]) {
    ensure(
      sameFile(join(program, part), join(source, part)),
      "既存の本体が別の版か、一部が不足しています。既存のファイルは上書きしません。",
    );
  }
  // Compare the shipped runtime tree without executing the existing copy.
  // A root export can still work while a subpath (e.g. /stdio) is missing.
  const modules = join(source, "node_modules");
  for (const file of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !/\.(?:[cm]?js|json|node)$/i.test(file.name)) continue;
    const path = relative(modules, join(file.parentPath, file.name));
    ensure(
      sameFile(join(program, "node_modules", path), join(modules, path)),
      "必要なパッケージが不足しているか、異なる版です。保管庫と設定を残し、導入元から本体を再配置してください。",
    );
  }
  if (existsSync(runtime)) {
    ensure(
      sameFile(runtime, process.execPath),
      "既存の Node.js が異なります。既存の本体は上書きしません。",
    );
    return runtime;
  }
  // A v1 installation from npm can keep its original Node path and trusted hooks.
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!localAbsolute(dir)) continue;
    const node = join(dir, "node.exe");
    if (existsSync(node) && sameFile(node, process.execPath)) return real(node);
  }
  throw new Fault(
    "conflict",
    "既存の導入に使った Node.js が見つかりません。手動の導入ガイドを確認してください。",
  );
}
function deploy(program: string) {
  const parent = dirname(program);
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(join(parent, ".setup-"));
  try {
    cpSync(source, temp, { recursive: true, filter: (path) => path !== join(source, "setup.mjs") });
    mkdirSync(join(temp, "runtime"));
    copyFileSync(process.execPath, join(temp, "runtime/node.exe"));
    copyFileSync(join(staging, "NODE-LICENSE"), join(temp, "runtime/LICENSE"));
    ensure(
      !existsSync(program) && plannedDir(program) === slash(program),
      "保存先が変わりました。再確認してください。",
    );
    renameSync(temp, program);
  } finally {
    if (existsSync(temp) && dirname(temp) === parent && basename(temp).startsWith(".setup-"))
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function start() {
  const input: Selection = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
  const root = process.env.LOCALAPPDATA;
  ensure(root && localAbsolute(root), "Windows の個人用アプリ保存先が見つかりません。");
  ensure(
    !process.env.MEMORY_SIDECAR_HOME || localAbsolute(process.env.MEMORY_SIDECAR_HOME),
    "MEMORY_SIDECAR_HOME は絶対パスで指定してください。",
  );
  const program = resolve(root, "Programs/MemorySidecar/node_modules/codex-memory-sidecar");
  ensure(plannedDir(program) === slash(program), "本体の保存先にリンクがあります。");
  const executable = installedRuntime(program);
  return wizard(input, {
    profile: homedir(),
    staging,
    home: stateHome(),
    program,
    sourceDist: join(source, "dist"),
    executable,
    deploy: () => deploy(program),
  });
}
start()
  .then((result) => process.stdout.write(JSON.stringify(result)))
  .catch((error) => {
    let message = "設定または保存先を確認してください。空き容量と書き込み権限も確認してください。";
    if (error instanceof Fault) {
      message =
        error.status === "scope_unbound"
          ? "コミットが 1 件以上ある Git プロジェクトのフォルダを選んでください。"
          : error.message;
    }
    process.stdout.write(JSON.stringify({ status: "error", message }));
    process.exitCode = 1;
  });
