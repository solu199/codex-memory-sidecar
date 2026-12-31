import { decodeHook } from "../clients/inputs.js";
import { type Client } from "../core/protocol.js";
import { hash, token } from "../core/text.js";
import { select } from "../core/select.js";
import { sameHead } from "../git/run.js";
import { directory, nearestTree } from "../scope/path.js";
import { lookup, locate } from "../scope/binding.js";
import { settings } from "../state/config.js";
import { forgetSession, getSession, inSession, newSession, saveSession } from "../state/session.js";
import { sourceStamp } from "../core/sources.js";
import { catalogFor } from "../core/freshness.js";
import { handoffStamp, handoffList } from "../vault/handoff.js";
import { readable } from "../state/pending.js";
import { vaultStamp } from "../vault/scan.js";
import { formatHook } from "./format.js";

export async function handleHook(home: string, client: Client, input: unknown, now = Date.now()) {
  const event = decodeHook(client, input);
  if (!event) return "";
  const s = settings(home);
  if (!s.config.projects.some((p) => p.allowed_clients.includes(client))) return "";
  const { actor, name } = event;
  const ag = client === "antigravity";
  return inSession(s, actor, async () => {
    if (name === "PreCompact" || (ag && event.prompt.trim() === "/compact")) {
      forgetSession(s, actor, now);
      return "";
    }
    const stored = getSession(s, actor, now);
    const prior = stored && !("blocked" in stored) ? stored : undefined;
    const cwd = directory(event.cwd);
    const nearest = nearestTree(cwd);
    if (
      ag &&
      (!event.roots.length || event.roots.some((p) => nearestTree(directory(p)) !== nearest))
    ) {
      // Antigravity may report the first workspace as cwd in BOTH sessions.
      forgetSession(s, actor, now, true);
      return "";
    }
    if (!nearest) {
      if (stored) forgetSession(s, actor, now, true);
      return "";
    }
    const task = hash(event.prompt);
    if (
      ag &&
      name === "PreInvocation" &&
      (event.num ?? 0) > 0 &&
      prior &&
      prior.task === task &&
      prior.location.tree === nearest &&
      (prior.nextBoundary ?? Infinity) > now &&
      sameHead(prior.location)
    ) {
      const cached = lookup(s, client, prior.location);
      readable(cached);
      if (
        cached.key === prior.key &&
        handoffStamp(cached) === prior.handoffs &&
        vaultStamp(cached) === prior.stamp &&
        prior.code &&
        sourceStamp(nearest, prior.code.paths) === prior.code.stamp
      )
        return "";
    }
    let b;
    try {
      b = locate(s, client, cwd);
    } catch (error) {
      if (stored) forgetSession(s, actor, now, true);
      throw error;
    }
    const start = name === "SessionStart";
    const eventId = name + "/" + (event.source ?? "") + "/" + task;
    if (
      start &&
      prior?.key === b.key &&
      prior.lastEvent === eventId &&
      now - (prior.lastStart ?? 0) < 1000
    )
      return "";
    // --conversation resumes Antigravity with PreInvocation(0) and no
    // SessionStart. Renew the handle on a new turn, not the sent catalog.
    const renew =
      ag &&
      name === "PreInvocation" &&
      event.num === 0 &&
      prior?.lastEvent?.startsWith("PreInvocation/") &&
      (prior.task !== task || (prior.lastInvocation ?? 0) > 0);
    const session =
      start || prior?.key !== b.key
        ? newSession(b, actor, now)
        : renew
          ? { ...prior, context: token() }
          : prior;
    session.location = b.location;
    const view = await catalogFor(b, now);
    const ranked = select(view.notes, now, { task: event.prompt });
    const supplement =
      !!renew || (ag && name === "PreInvocation" && event.num === 0 && session.task !== task);
    const skipped = Object.values(view.skipped).reduce((sum, n) => sum + n, 0);
    const stamp = ag ? handoffStamp(b) : undefined;
    const transfers = handoffList(b, now).active;
    const out = formatHook(
      event,
      b.project.id,
      session,
      ranked,
      supplement,
      skipped,
      transfers[0]?.data,
    );
    session.handoffs = stamp;
    if (start) session.lastStart = now;
    session.lastEvent = eventId;
    session.lastInvocation = event.num;
    session.task = task;
    session.stamp = view.stamp;
    if (ag) {
      session.code = view.code;
      const next = view.notes.reduce(
        (min, n) =>
          Math.min(min, n.from > now ? n.from : Infinity, n.until > now ? n.until : Infinity),
        Math.min(...transfers.map((t) => t.expires)),
      );
      session.nextBoundary = Number.isFinite(next) ? next : undefined;
    }
    saveSession(s, session, prior);
    return out;
  });
}
