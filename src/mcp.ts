#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { commandArgs } from "./clients/inputs.js";
import { Fault } from "./core/protocol.js";
import { Resolver } from "./scope/resolve.js";
import { ApplyService } from "./mcp/apply.js";
import { applySchema } from "./mcp/apply-schema.js";
import { ReadService } from "./mcp/reads.js";
import { descriptions, schemas, type ToolName } from "./mcp/schema.js";
import { settings } from "./state/config.js";
import { expireSessions } from "./state/session.js";

const flags = process.argv.slice(2);
const readOnly = flags.includes("--read-only");
const options = commandArgs(flags.filter((a) => a !== "--read-only"));
if (!options) {
  console.error("memory-sidecar mcp --client <codex|claude-code|antigravity> [--home path]");
  process.exit(2);
}
const { client, home } = options;
try {
  expireSessions(settings(home), Date.now());
} catch {
  /* Setup may happen after startup. */
}
async function reply(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    const issue =
      error instanceof Fault
        ? error
        : new Fault("unavailable", "保管先または設定を確認してください。");
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ status: issue.status, message: issue.message }),
        },
      ],
    };
  }
}
function tool<K extends ToolName>(key: K) {
  return {
    description: descriptions[key],
    inputSchema: schemas[key],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}
function createServer() {
  const server = new McpServer({ name: "memory-sidecar", version: "1.0.0" });
  const service = new ReadService(
    new Resolver(home, client, {
      cwd: process.cwd(),
      claudeProject: process.env.CLAUDE_PROJECT_DIR,
      claudeSession: process.env.CLAUDE_CODE_SESSION_ID,
    }),
  );
  server.registerTool("memory_recall", tool("memory_recall"), (args, ctx) =>
    reply(() => service.recall(args, ctx.mcpReq._meta)),
  );
  server.registerTool("memory_search", tool("memory_search"), (args, ctx) =>
    reply(() => service.search(args, ctx.mcpReq._meta)),
  );
  server.registerTool("memory_read", tool("memory_read"), (args, ctx) =>
    reply(() => service.read(args, ctx.mcpReq._meta)),
  );
  if (!readOnly) {
    const writer = new ApplyService(service);
    server.registerTool(
      "memory_apply",
      {
        description:
          "記憶の作成、局所訂正、統合、撤回、確認または明示した引き継ぎ。既存は同じ context で memory_read した id と revision が必要。長期変更には reason を添えます。",
        inputSchema: applySchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      (args, ctx) => reply(() => writer.apply(args, ctx.mcpReq._meta)),
    );
  }
  return server;
}
await serveStdio(createServer, { legacy: "serve" });
