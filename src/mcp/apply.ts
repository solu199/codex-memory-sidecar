import { randomBytes } from "node:crypto";
import { ensure, Fault, unbound } from "../core/protocol.js";
import { clip, digest, hash } from "../core/text.js";
import { catalogFor, inspection } from "../core/freshness.js";
import { collisions } from "../core/select.js";
import { source } from "../core/sources.js";
import { verifySources } from "../git/verify.js";
import { changeRecord } from "../history/changes.js";
import { nextId } from "../history/log.js";
import type { FileEdit } from "../history/paths.js";
import {
  acknowledge,
  publish,
  replay,
  withWriter,
  type WriteObserver,
} from "../history/transaction.js";
import type { RequestScope } from "../scope/resolve.js";
import { archive, openUri, permanentId, preventRevival } from "../vault/archive.js";
import type { Note } from "../vault/markdown.js";
import { current, type Catalog } from "../vault/scan.js";
import { validateApply, type Apply } from "./apply-schema.js";
import { changeHandoff } from "./handoff.js";
import { propose } from "./propose.js";
import { requireReadable, type ReadService } from "./reads.js";

function changed(): never {
  throw new Fault(
    "changed",
    "対象、版、根拠または作業場所が変わりました。原文を再読してください。",
  );
}
function signature(a: Apply) {
  const request = { ...a };
  delete request.workspace_path;
  delete request.context;
  delete request.request_id;
  return hash(JSON.stringify(request));
}
function existing(
  read: ReadService,
  scope: RequestScope,
  view: Catalog,
  now: number,
  id: string,
  revision: string,
) {
  const receipt = read.reads.get(scope, id, now);
  const n = view.notes.find((note) => note.id === id);
  if (
    !receipt?.complete ||
    !n ||
    n.revision !== revision ||
    n.path !== receipt.path ||
    n.text !== receipt.text ||
    n.assessment?.proof !== receipt.proof
  )
    changed();
  for (const dep of receipt.dependencies)
    if (!view.notes.some((o) => o.id === dep.id && o.path === dep.path && o.text === dep.text))
      changed();
  return n;
}
function ownedScope(req: RequestScope, a: Apply, n: Note | undefined, others: Note[]) {
  const project = req.binding.project;
  const local = "Projects/" + project.id;
  const scope = n?.scope ?? (a.scope === "shared" ? "Shared" : local);
  if (scope === "Shared" && !project.shared_write) unbound();
  ensure(
    !a.scope || (a.scope === "shared") === (scope === "Shared"),
    "対象の所属を確認してください。",
  );
  ensure(
    others.every((o) => o.scope === scope) && new Set([n, ...others]).size === 1 + others.length,
    "統合対象は同じ範囲の異なるノートを指定してください。",
  );
  return scope;
}

export class ApplyService {
  constructor(
    readonly reader: ReadService,
    private readonly observe?: WriteObserver,
  ) {}
  async apply(
    input: unknown,
    meta: Record<string, unknown> = {},
    time?: number,
  ): Promise<Record<string, unknown>> {
    const a = validateApply(input);
    const clock = () => time ?? Date.now();
    const start = this.reader.resolver.resolve(a, meta, clock());
    // A validated absolute fallback establishes the project for a new
    // request. Changes to existing notes still need this server's full read.
    if (!a.context && !a.workspace_path && !start.session && !start.actor) unbound();
    const { settings: s, project, location, client } = start.binding;
    const request_id = a.request_id ?? "req_" + randomBytes(6).toString("hex");
    // A retried long-term change belongs to a project even if another
    // authorized client resumes it. Handoffs are worktree and branch local.
    const target =
      a.action === "handoff"
        ? [location.tree, location.ref, location.ref === "HEAD" ? location.commit : null]
        : [];
    const key = hash(JSON.stringify([project.id, location.common, ...target, request_id]));
    const sign = signature(a);
    const resolve = () => {
      const scope = this.reader.resolver.resolve({ ...a, context: start.context }, meta, clock());
      if (
        scope.binding.key !== start.binding.key ||
        scope.binding.location.commit !== location.commit
      )
        changed();
      return scope;
    };
    return withWriter(s, async () => {
      const req = resolve();
      const b = req.binding;
      const previous = replay(s, key, sign);
      if (previous) {
        if (previous.scope === "Shared" && !project.shared_write) unbound();
        return previous;
      }
      function done(result: Record<string, unknown>) {
        acknowledge(s, { key, signature: sign, result });
        return result;
      }
      const now = clock();
      if (a.action === "handoff") return done(changeHandoff(b, a, now, request_id));
      const view = await catalogFor(b, now);
      const get = (catalog: Catalog, id: string, revision: string) =>
        existing(this.reader, req, catalog, clock(), id, revision);
      const old = a.id ? get(view, a.id, a.revision!) : undefined;
      const others = (a.others ?? []).map((o) => get(view, o.id, o.revision));
      const scope = ownedScope(req, a, old, others);
      const reason = a.reason!;
      if (a.action === "retire" && a.sources)
        ensure(
          a.sources.every((p) => source(p).type !== "invalid"),
          "撤回の根拠を確認してください。",
        );
      const proposed =
        a.action !== "retire" ? await propose(a, b, view, scope, now, old, others) : undefined;
      const note = proposed?.note;
      const files: FileEdit[] = [];
      const id_map: Record<string, string> = {};
      const targets: Parameters<typeof changeRecord>[6] = [];
      if (note) {
        if (old?.text === note.text)
          return done({
            status: "unchanged",
            request_id,
            scope,
            id: note.id,
            revision: note.revision,
            freshness: note.freshness,
            body_changed: false,
            warnings: proposed!.warnings,
          });
        if (old && old.id !== note.id) id_map[old.id] = note.id;
        if (view.duplicates.has(note.id) || view.notes.some((n) => n !== old && n.id === note.id))
          changed();
        const remaining = view.notes.filter((n) => n !== old && !others.includes(n));
        requireReadable(req.context, note, [...remaining, note], now);
        files.push({ path: note.path, before: old?.text ?? null, after: note.text });
        targets.push({
          title: note.title,
          id: note.id,
          path: note.path,
          before: old?.revision,
          after: note.revision,
        });
      }
      const change_id = nextId(s.config);
      for (const item of note ? others : [old!]) {
        const id = permanentId(item.id);
        if (id !== item.id || note) id_map[item.id] = note?.id ?? id;
        const record = archive(item, id, reason, change_id, a.sources ?? [], note);
        files.push(...record.files);
        targets.push({
          title: item.title,
          id,
          path: record.path,
          before: item.revision,
          after: "rev_" + digest(record.text),
        });
      }
      const silent = a.action === "verify" || (a.ensure_id && !a.edits);
      if (!silent)
        files.push(
          changeRecord(
            scope,
            change_id,
            now,
            client,
            a.action,
            reason,
            targets,
            note?.sources ?? a.sources ?? old?.sources,
          ),
        );
      const target = targets[0];
      const result = {
        status: "applied",
        request_id,
        scope,
        change_id,
        id: target.id,
        path: target.path,
        title: target.title,
        obsidian_uri: openUri(s.config.vault_path, target.path),
        reason,
        revision: target.after,
        previous_revision: target.before ?? null,
        body_changed: note ? note.body !== old?.body : false,
        id_map,
        freshness: note?.freshness ?? null,
        warnings: proposed?.warnings ?? [],
      };
      await publish(
        s,
        {
          scope,
          change: change_id,
          subject: "ai(" + client + "): " + clip(reason, 180),
          files,
          receipt: { key, signature: sign, result },
          recheck: async () => {
            const fresh = resolve().binding;
            const time = clock(),
              latest = await catalogFor(fresh, time);
            if (old) get(latest, old.id, old.revision);
            for (const o of others) get(latest, o.id, o.revision);
            if (!note) return;
            if (
              latest.duplicates.has(note.id) ||
              latest.notes.some((n) => n.id === note.id && n.path !== note.path)
            )
              changed();
            const currentOthers = latest.notes.filter(
              (n) => n.id !== old?.id && !others.some((o) => o.id === n.id) && current(n, time),
            );
            if (
              note.status === "active" &&
              !silent &&
              collisions([...currentOthers, note]).has(note.id)
            )
              changed();
            if (!silent) await preventRevival(fresh, note);
            const assessed = await inspection(fresh, latest, time).assess({ ...note });
            if (assessed.proof !== note.assessment?.proof) changed();
            if (proposed?.checkRefs.length) verifySources(fresh, proposed.checkRefs);
          },
        },
        this.observe,
      );
      return result;
    });
  }
}
