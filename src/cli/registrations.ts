import { join } from "node:path";
import { clients, ensure } from "../core/protocol.js";
import { slash } from "../scope/path.js";

// Generate exact commands without opening any client settings.
export function registrations(
  home: string,
  dist: string,
  access: "read" | "write" = "read",
  executable = process.execPath,
) {
  const node = slash(executable);
  const hook = slash(join(dist, "hook.js"));
  const mcp = slash(join(dist, "mcp.js"));
  const targets = {
    codex: {
      hooks: "$CODEX_HOME/hooks.json",
      mcp: "$CODEX_HOME/config.toml",
      key: "mcp_servers.memory-sidecar",
    },
    "claude-code": {
      hooks: "~/.claude/settings.json",
      mcp: "claude mcp add --scope user",
      key: "memory-sidecar",
    },
    antigravity: {
      hooks: "~/.gemini/config/hooks.json",
      mcp: "~/.gemini/config/mcp_config.json",
      key: "mcpServers.memory-sidecar",
    },
  };
  return Object.fromEntries(
    clients.map((client) => {
      const args = ["--client", client, "--home", home];
      const windowsPS = process.platform === "win32" && client === "codex";
      const command =
        (windowsPS ? "& " : "") +
        [node, hook, ...args]
          .map((v) => {
            ensure(!/\p{Cc}/u.test(v), "起動パスを確認してください。");
            if (windowsPS) return "'" + v.replaceAll("'", "''") + "'";
            ensure(!/["`$]/.test(v), "Hook 起動パスに解釈が必要な文字が含まれています。");
            return '"' + v.replaceAll("\\", "\\\\") + '"';
          })
          .join(" ");
      const handler = { type: "command", command, timeout: 5 };
      const ag = client === "antigravity";
      const events = ag
        ? ["SessionStart", "PreInvocation"]
        : ["SessionStart", "UserPromptSubmit", "PreCompact"];
      const hooks = Object.fromEntries(
        events.map((event) => [event, [ag ? handler : { hooks: [handler] }]]),
      );
      return [
        client,
        {
          targets: targets[client],
          hooks: ag ? { "memory-sidecar": hooks } : { hooks },
          mcp: {
            command: node,
            args: [mcp, ...args, ...(access === "read" ? ["--read-only"] : [])],
          },
        },
      ];
    }),
  );
}
