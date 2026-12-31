import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { handleHook } from "../src/hook/handle.js";
import { context, dist, fixture, start } from "./fixture.js";

describe("built server over stdio", () => {
  it.each(["2025-06-18", "2025-11-25", "2026-07-28"])(
    "negotiates %s and carries conversation metadata on each call",
    async (version) => {
      const x = await fixture();
      const original = "仕分けの手順\r\n本文だけの合図\r\n";
      x.write("無題.md", original);
      const files = x.snapshot();
      const ref = context(await handleHook(x.home, "codex", start(x.repo, "observed")));
      const args =
        version === "2025-06-18" ? [join(dist, "cli.js"), "mcp"] : [join(dist, "mcp.js")];
      const child = spawn(process.execPath, [...args, "--client", "codex", "--home", x.home], {
        cwd: x.repo,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const timeout = setTimeout(() => child.kill(), 35_000);
      const end = once(child, "close");
      const rows = createInterface({ input: child.stdout, crlfDelay: Infinity })[
        Symbol.asyncIterator
      ]();
      let stderr = "",
        next = 0;
      child.stderr.on("data", (buf) => {
        stderr += buf.toString();
      });
      const clientInfo = { name: "fixture", version: "1.0" };
      const modern = version === "2026-07-28";
      const meta = modern
        ? {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientInfo": clientInfo,
            "io.modelcontextprotocol/clientCapabilities": {},
          }
        : {};
      function send(method: string, params: unknown, id?: number) {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      }
      async function rpc(method: string, params: unknown) {
        const id = ++next;
        send(method, params, id);
        const row = await rows.next();
        if (row.done) throw Error("no stdio response");
        const response = JSON.parse(row.value);
        expect(response).toMatchObject({ id, jsonrpc: "2.0" });
        expect(response.error).toBeUndefined();
        return response.result;
      }
      async function call(
        name: string,
        input: unknown,
        threadId = "observed",
        expectError = false,
      ) {
        const result = await rpc("tools/call", {
          _meta: { ...meta, threadId },
          name,
          arguments: input,
        });
        expect(Boolean(result.isError)).toBe(expectError);
        expect(result.content).toHaveLength(1);
        expect(result.content[0].type).toBe("text");
        return JSON.parse(result.content[0].text);
      }
      try {
        if (modern) {
          const server = await rpc("server/discover", { _meta: meta });
          expect(server.supportedVersions).toContain(version);
        } else {
          const server = await rpc("initialize", {
            protocolVersion: version,
            capabilities: {},
            clientInfo,
          });
          expect(server.protocolVersion).toBe(version);
          send("notifications/initialized", {});
        }
        const { tools } = await rpc("tools/list", { _meta: meta });
        expect(tools.map((t: { name: string }) => t.name)).toEqual([
          "memory_recall",
          "memory_search",
          "memory_read",
          "memory_apply",
        ]);
        expect(tools[3]).toMatchObject({
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
        });
        for (const tool of tools.slice(0, 3))
          expect(tool).toMatchObject({
            annotations: { readOnlyHint: true, destructiveHint: false },
            inputSchema: { type: "object" },
          });
        const listing = await call("memory_recall", {});
        expect(listing).toMatchObject({
          status: "ok",
          context: ref,
          items: [{ id: "tmp_0bd635ad", title: "〔仮題〕仕分けの手順" }],
        });
        const lookup = await call("memory_search", { query: "本文だけの合図", context: ref });
        expect(lookup.items[0].id).toBe(listing.items[0].id);
        expect(JSON.stringify(lookup)).not.toContain("本文だけの合図");
        const input = { id: lookup.items[0].id, context: ref };
        expect(await call("memory_read", input)).toMatchObject({
          status: "ok",
          text: original,
          revision: expect.stringMatching(/^rev_[0-9a-f]{12}$/),
        });
        expect(await call("memory_read", input, "another", true)).toMatchObject({
          status: "scope_unbound",
        });
        expect(await call("memory_search", {}, "observed", true)).toMatchObject({
          status: "rejected",
        });
        expect(x.snapshot()).toEqual(files);
        const n = await call("memory_read", input);
        const edited = await call("memory_apply", {
          ...input,
          revision: n.revision,
          action: "update",
          reason: "採番",
          ensure_id: true,
        });
        expect(edited).toMatchObject({
          status: "applied",
          id: expect.stringMatching(/^n_[a-z0-9]{8}$/),
          change_id: "CH-001",
          body_changed: false,
        });
        expect((await call("memory_read", { id: edited.id, context: ref })).text).toContain(
          original,
        );
      } finally {
        child.stdin.end();
        const [code] = await end;
        clearTimeout(timeout);
        expect(code).toBe(0);
        expect(stderr).toBe("");
      }
    },
    45_000,
  );
});
