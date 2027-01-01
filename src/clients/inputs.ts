import { type Client, isClient, record } from "../core/protocol.js";
import { stateHome } from "../state/config.js";
import { actorId } from "../state/session.js";

export function commandArgs(args: string[]) {
  let client: Client | undefined, home: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i],
      val = args[i + 1];
    if (!val) return;
    if (flag === "--client" && !client && isClient(val)) client = val;
    else if (flag === "--home" && !home) home = val;
    else return;
  }
  return client ? { client, home: stateHome(home) } : undefined;
}

export interface HookEvent {
  name: "SessionStart" | "UserPromptSubmit" | "PreInvocation" | "PreCompact";
  client: Client;
  actor: string;
  cwd: string;
  roots: string[];
  prompt: string;
  source?: string;
  num?: number;
}
export function decodeHook(client: Client, input: unknown): HookEvent | undefined {
  if (!record(input)) return;
  const ag = client === "antigravity";
  const name = ag ? input.hookEventName : input.hook_event_name;
  const sid = ag ? input.conversationId : input.session_id;
  if (typeof sid !== "string" || !sid || typeof input.cwd !== "string" || !input.cwd) return;
  const base = { client, cwd: input.cwd, actor: actorId(client, sid) };
  if (ag) {
    if (name !== "SessionStart" && name !== "PreInvocation") return;
    if (
      name === "PreInvocation" &&
      (!Number.isSafeInteger(input.invocationNum) || Number(input.invocationNum) < 0)
    )
      return;
    const roots = input.workspacePaths;
    if (!Array.isArray(roots) || !roots.every((p) => typeof p === "string")) return;
    if (input.lastUserInput !== undefined && typeof input.lastUserInput !== "string") return;
    return {
      ...base,
      name,
      roots,
      prompt: input.lastUserInput ?? "",
      num: name === "PreInvocation" ? Number(input.invocationNum) : undefined,
    };
  }
  if (name === "SessionStart") {
    if (
      typeof input.source !== "string" ||
      !["startup", "resume", "compact", "clear", "fork"].includes(input.source)
    )
      return;
    return { ...base, name, source: input.source, roots: [], prompt: "" };
  }
  if (name === "UserPromptSubmit" && typeof input.prompt === "string")
    return { ...base, name, roots: [], prompt: input.prompt };
  if (name === "PreCompact" && ["manual", "auto"].includes(String(input.trigger)))
    return { ...base, name, roots: [], prompt: "" };
}

export function wrap(event: HookEvent, content: string) {
  return JSON.stringify(
    event.client === "antigravity"
      ? { injectSteps: [{ systemMessage: { systemMessage: content } }] }
      : { hookSpecificOutput: { hookEventName: event.name, additionalContext: content } },
  );
}
