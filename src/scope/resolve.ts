import { type Client, record, unbound } from "../core/protocol.js";
import { token } from "../core/text.js";
import { settings } from "../state/config.js";
import { actorId, byReference, getSession, queryLifetime, type Session } from "../state/session.js";
import { directory, nearestTree } from "./path.js";
import { locate, type Binding } from "./binding.js";

export interface Selector {
  context?: string;
  workspace_path?: string;
}
export interface Origin {
  cwd: string;
  claudeProject?: string;
  claudeSession?: string;
}
export interface RequestScope {
  binding: Binding;
  context: string;
  actor?: string;
  session?: Session;
}
interface Quote {
  actor?: string;
  key: string;
  tree: string;
  expires: number;
}

function text(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}
function codexRoots(meta: Record<string, unknown>): string[] {
  let turn = meta["x-codex-turn-metadata"];
  if (typeof turn === "string") {
    try {
      turn = JSON.parse(turn);
    } catch {
      return [];
    }
  }
  if (!record(turn) || !record(turn.workspaces)) return [];
  return Object.keys(turn.workspaces);
}
function hints(client: Client, origin: Origin, meta: Record<string, unknown>) {
  if (client === "codex")
    return { sid: text(meta.threadId) ?? text(meta.sessionId), roots: codexRoots(meta) };
  if (client === "claude-code")
    return { sid: origin.claudeSession, roots: origin.claudeProject ? [origin.claudeProject] : [] };
  // The parent conversation id is deliberately not a substitute for a child's id.
  return { sid: text(meta["antigravity.google/conversation_id"]), roots: [] };
}

export class Resolver {
  private readonly quotes = new Map<string, Quote>();
  constructor(
    readonly home: string,
    readonly client: Client,
    readonly origin: Origin,
  ) {}
  resolve(input: Selector, meta: Record<string, unknown> = {}, now = Date.now()): RequestScope {
    const { client, origin } = this;
    const conf = settings(this.home);
    if (!conf.config.projects.some((p) => p.allowed_clients.includes(client))) unbound();
    const { sid, roots } = hints(client, origin, meta);
    const actor = sid ? actorId(client, sid) : undefined;
    const stored = actor ? getSession(conf, actor, now) : undefined;
    const blocked = stored && "blocked" in stored;
    const ref = input.context;
    for (const [id, q] of this.quotes) if (q.expires <= now) this.quotes.delete(id);
    const q = ref ? this.quotes.get(ref) : undefined;
    const fromHook = ref && !q ? byReference(conf, client, ref, now) : undefined;
    if (ref && !q && !fromHook) unbound();
    if (q && q.actor !== actor) unbound();
    if (fromHook && actor && fromHook.actor !== actor) unbound();
    if (blocked && !input.workspace_path && !q) unbound();
    const mapped = fromHook ?? (stored && !("blocked" in stored) ? stored : undefined);
    const provided =
      input.workspace_path === undefined ? undefined : directory(input.workspace_path);
    const targets = new Set(roots.map((r) => nearestTree(directory(r))));
    if (targets.has(undefined)) unbound();
    // An explicit verified handle/path outranks a launcher's repository.
    // Product-supplied roots and conversation identity still constrain it.
    // A neutral launcher directory is not workspace evidence. Only use a
    // previous Hook in this conversation when a matching context was supplied
    // or an independent workspace signal confirms the binding.
    const explicit = provided ?? fromHook?.location.tree ?? q?.tree;
    if (targets.size > 1 && !explicit) unbound();
    const startup = explicit ? undefined : nearestTree(directory(origin.cwd));
    const path = explicit ?? (targets.size === 1 ? roots[0] : startup);
    if (!path) unbound();
    const b = locate(conf, client, path);
    if (targets.size && !targets.has(b.location.tree)) unbound();
    if (startup && startup !== b.location.tree) unbound();
    if ((q && q.key !== b.key) || (mapped && mapped.key !== b.key)) unbound();
    if (mapped && !q)
      return { binding: b, actor: mapped.actor, context: mapped.context, session: mapped };
    const context = ref ?? token();
    if (!q)
      this.quotes.set(context, {
        actor,
        key: b.key,
        tree: b.location.tree,
        expires: now + queryLifetime,
      });
    return { binding: b, context, actor };
  }
}
