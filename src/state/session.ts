import { join } from "node:path";
import { readdirSync, rmSync } from "node:fs";
import type { Client } from "../core/protocol.js";
import { contextPattern } from "../core/protocol.js";
import { hash, token } from "../core/text.js";
import type { Location } from "../git/run.js";
import type { Binding } from "../scope/binding.js";
import type { Settings } from "./config.js";
import { exclusive, readOptional, writeJson } from "./files.js";

export const hookLifetime = 24 * 60 * 60_000;
export const queryLifetime = 10 * 60_000;
export interface Delivery {
  revision: string;
  warning: string;
  detail: boolean;
}
export interface Session {
  actor: string;
  epoch: string;
  client: Client;
  expires: number;
  key: string;
  location: Location;
  context: string;
  sent: Record<string, Delivery>;
  read: Record<string, string>;
  stamp?: string;
  handoffs?: string;
  preview?: string;
  code?: { paths: string[]; stamp: string };
  task?: string;
  catalog?: string;
  lastStart?: number;
  nextBoundary?: number;
  lastEvent?: string;
  lastInvocation?: number;
}
interface Blocked {
  blocked: true;
  epoch: string;
  expires: number;
}
interface Handle {
  actor: string;
  expires: number;
  epoch: string;
}
export function actorId(client: Client, id: string) {
  return hash(client + "\0" + id);
}
function sessionPath(s: Settings, actor: string) {
  return join(s.home, "sessions", actor + ".json");
}
function handlePath(s: Settings, ctx: string) {
  return join(s.home, "refs", ctx + ".json");
}
export function newSession(b: Binding, actor: string, now: number): Session {
  return {
    actor,
    client: b.client,
    epoch: b.settings.epoch,
    expires: now + hookLifetime,
    key: b.key,
    location: b.location,
    context: token(),
    sent: {},
    read: {},
  };
}
export function getSession(s: Settings, actor: string, now: number): Session | Blocked | undefined {
  if (!/^[a-f0-9]{64}$/.test(actor)) return;
  const stored = readOptional<Session | Blocked>(sessionPath(s, actor));
  if (!stored || stored.epoch !== s.epoch || !(stored.expires > now)) return;
  if ("blocked" in stored) return stored;
  if (stored.actor !== actor || !contextPattern.test(stored.context)) return;
  return stored;
}
export function byReference(s: Settings, client: Client, ctx: string, now: number) {
  if (!contextPattern.test(ctx)) return;
  const ref = readOptional<Handle>(handlePath(s, ctx));
  if (ref?.epoch !== s.epoch || !(ref.expires > now)) return;
  const state = getSession(s, ref.actor, now);
  if (state && !("blocked" in state) && state.client === client && state.context === ctx)
    return state;
}
export function inSession<T>(s: Settings, actor: string, work: () => T | Promise<T>) {
  return exclusive(sessionPath(s, actor) + ".lock", work, 750);
}
export function saveSession(s: Settings, fresh: Session, previous?: Session) {
  writeJson(sessionPath(s, fresh.actor), fresh);
  if (previous?.context !== fresh.context) {
    const { actor, epoch, expires } = fresh;
    writeJson(handlePath(s, fresh.context), { actor, epoch, expires });
    if (previous) rmSync(handlePath(s, previous.context), { force: true });
  }
}
export function forgetSession(s: Settings, actor: string, now: number, blocked = false) {
  const prior = getSession(s, actor, now);
  if (prior && !("blocked" in prior)) rmSync(handlePath(s, prior.context), { force: true });
  if (blocked)
    writeJson(sessionPath(s, actor), {
      blocked: true,
      epoch: s.epoch,
      expires: now + hookLifetime,
    });
  else rmSync(sessionPath(s, actor), { force: true });
}
export async function rememberRead(
  s: Settings,
  session: Session,
  id: string,
  revision: string,
  now: number,
) {
  await inSession(s, session.actor, () => {
    const current = getSession(s, session.actor, now);
    if (!current || "blocked" in current || current.context !== session.context) return;
    current.read[id] = revision;
    saveSession(s, current, current);
  });
}
// Never do a registry-wide scan on the Hook hot path.
export function expireSessions(s: Settings, now: number) {
  for (const folder of ["sessions", "refs"]) {
    let files: string[];
    try {
      files = readdirSync(join(s.home, folder));
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/^(?:[a-f0-9]{64}|ctx_[a-f0-9]{12})\.json$/.test(file)) continue;
      const path = join(s.home, folder, file);
      const entry = readOptional<Handle>(path);
      if (entry && (entry.expires <= now || entry.epoch !== s.epoch)) rmSync(path, { force: true });
    }
  }
}
