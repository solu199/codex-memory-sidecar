import { join } from "node:path";
import type { Client } from "../core/protocol.js";
import { settings, type Settings } from "./config.js";
import { writeJson, readOptional } from "./files.js";

const names = new Set<string>();
function path(home: string, client: Client, tool: string) {
  return join(home, "observed", client + "-" + tool + ".json");
}
// No note, prompt, ID, path or tool arguments. Evidence of local execution
// only, separate from client consent and end-to-end delivery.
export function observed(home: string, client: Client, tool: string) {
  try {
    const { epoch } = settings(home);
    if (names.has(tool + epoch)) return;
    writeJson(path(home, client, tool), { epoch, at: Date.now() });
    names.add(tool + epoch);
  } catch {
    /* A diagnostic marker must not change the tool result. */
  }
}
export function toolsSeen(s: Settings, client: Client, tools: string[]) {
  const now = Date.now();
  return tools.filter((tool) => {
    const data = readOptional<{ epoch: string; at: number }>(path(s.home, client, tool));
    return data?.epoch === s.epoch && now - data.at < 86400000 && data.at <= now;
  });
}
