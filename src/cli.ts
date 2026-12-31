#!/usr/bin/env node
import { parseArgs } from "node:util";
import { Fault, ensure } from "./core/protocol.js";
import { stateHome } from "./state/config.js";

const help = `memory-sidecar setup --vault <empty-dir> [--yes]
memory-sidecar bind <repo> [--project <id>] [--default-branch <branch>] [--clients <csv>] [--shared-read] [--yes]
memory-sidecar unbind <repo> [--yes]
memory-sidecar undo CH-001 [--yes]
memory-sidecar doctor
memory-sidecar hook|mcp --client codex|claude-code|antigravity
--home <directory> / MEMORY_SIDECAR_HOME で保存先を指定します。undo のプレビューでは対象内の人の差分だけを先に保全します。`;
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "hook" || command === "mcp") {
    process.argv.splice(2, 1);
    if (command === "hook") await import("./hook.js");
    else await import("./mcp.js");
    return;
  }
  if (!command || command === "--help" || command === "-h") {
    console.log(help);
    return;
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    allowNegative: true,
    options: {
      home: { type: "string" },
      yes: { type: "boolean" },
      vault: { type: "string" },
      project: { type: "string" },
      clients: { type: "string" },
      "default-branch": { type: "string" },
      "shared-read": { type: "boolean" },
      "shared-write": { type: "boolean" },
    },
  });
  const opt = { ...values, home: stateHome(values.home) };
  const supported: Record<string, string[]> = {
    setup: ["vault", "yes"],
    doctor: [],
    undo: ["yes"],
    bind: ["project", "clients", "default-branch", "shared-read", "shared-write", "yes"],
    unbind: ["yes"],
  };
  ensure(
    Object.hasOwn(supported, command) &&
      Object.keys(values).every((k) => k === "home" || supported[command].includes(k)) &&
      positionals.length ===
        Number(command === "bind" || command === "unbind" || command === "undo"),
    help,
  );
  const { setup, bind, doctor } = await import("./cli/admin.js");
  const output =
    command === "undo"
      ? await (await import("./history/undo.js")).undo(opt.home, positionals[0], !!opt.yes)
      : command === "setup"
        ? await setup(opt, import.meta.dirname)
        : command === "doctor"
          ? doctor(opt.home)
          : await bind(command === "bind" ? "bind" : "unbind", positionals[0], opt);
  console.log(JSON.stringify(output, null, 2));
  if (output.status === "not_installed" || output.status === "unavailable") process.exitCode = 1;
}
main().catch((error) => {
  const arg = error?.code?.startsWith("ERR_PARSE_ARGS");
  const issue =
    error instanceof Fault
      ? error
      : new Fault(
          arg ? "rejected" : "unavailable",
          arg ? help : "設定または実行環境を確認してください。",
        );
  console.error(JSON.stringify({ status: issue.status, message: issue.message }));
  process.exitCode = issue.status === "rejected" ? 2 : 1;
});
