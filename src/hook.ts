#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { commandArgs } from "./clients/inputs.js";
import { handleHook } from "./hook/handle.js";

// This is an optional synchronous host hook. A missing Vault, malformed input
// or locked state must never interrupt the user's session or print diagnostics.
try {
  const args = commandArgs(process.argv.slice(2));
  if (args) {
    const input = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
    const answer = await handleHook(args.home, args.client, input);
    if (answer) writeFileSync(1, answer);
  }
} catch {
  process.exitCode = 0;
}
