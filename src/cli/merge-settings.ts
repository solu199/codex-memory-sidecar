import { isDeepStrictEqual } from "node:util";
import {
  parseTree,
  getNodeValue,
  modify,
  applyEdits,
  type ParseError,
  type JSONPath,
  type Node,
} from "jsonc-parser";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { ensure, Fault, record, type Client } from "../core/protocol.js";

const key = "memory-sidecar";
const invalid = "設定の構文、キーの重複、登録の形式を確認してください。";
export interface Command {
  command: string;
  args: string[];
}
export interface Definition {
  mcp: Command;
  hooks: Record<string, unknown>;
}
export function conflict(): never {
  throw new Fault(
    "conflict",
    "同名の登録、重複または手動編集があります。個人設定は変更していません。",
  );
}
function json(text: string) {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  ensure(!errors.length && root?.type === "object", invalid);
  function unique(n: Node) {
    const keys = new Set<string>();
    for (const child of n.children ?? []) {
      if (child.type === "property") {
        const name = child.children![0].value;
        ensure(!keys.has(name), invalid);
        keys.add(name);
      }
      unique(child);
    }
  }
  unique(root);
  return JSON.parse(JSON.stringify(getNodeValue(root))) as Record<string, unknown>;
}
function jsonEdit(text: string, path: JSONPath, value: unknown) {
  const updated = applyEdits(
    text,
    modify(text, path, value, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
        eol: text.includes("\r\n") ? "\r\n" : "\n",
      },
    }),
  );
  json(updated);
  return updated;
}
function object(value: unknown) {
  if (value === undefined) return {};
  ensure(record(value), invalid);
  return value;
}
function groupCommands(group: unknown, ag: boolean) {
  if (!record(group)) return [];
  const commands = ag ? [group] : group.hooks;
  if (!Array.isArray(commands)) return [];
  return commands.flatMap((row) =>
    record(row) && typeof row.command === "string" ? [row.command] : [],
  );
}

export function hookSettings(text: string, client: Client, definition: Definition) {
  const root = json(text),
    ag = client === "antigravity";
  const parent = ag ? key : "hooks";
  const current = object(root[parent]);
  const desired = object(definition.hooks[parent]);
  const disabled =
    root.disableAllHooks === true ||
    root.hooksDisabled === true ||
    current.enabled === false ||
    current.disabled === true;
  let present = 0;
  for (const [event, groups] of Object.entries(desired)) {
    ensure(Array.isArray(groups), invalid);
    const wanted = groups[0];
    const command = groupCommands(wanted, ag)[0];
    const entries = current[event] ?? [];
    ensure(Array.isArray(entries), invalid);
    const contenders = entries.filter((g) =>
      groupCommands(g, ag).some(
        (c) =>
          c === command ||
          (/(?:^|[\\/])hook\.js["']?\s/.test(c) &&
            c.includes("--client") &&
            c.includes(client) &&
            c.includes("--home")),
      ),
    );
    if (contenders.length > 1 || (ag && entries.length && !contenders.length)) conflict();
    if (contenders.length) {
      if (!isDeepStrictEqual(contenders[0], wanted)) conflict();
      present++;
      continue;
    }
    text =
      current[event] === undefined
        ? jsonEdit(text, [parent, event], [wanted])
        : jsonEdit(text, [parent, event, -1], wanted);
  }
  return { text, present, expected: Object.keys(desired).length, disabled };
}
function match(existing: Record<string, unknown>, spec: Command) {
  if (existing.command !== spec.command || !Array.isArray(existing.args)) conflict();
  const base = (args: unknown[]) => (args.at(-1) === "--read-only" ? args.slice(0, -1) : args);
  if (!isDeepStrictEqual(base(existing.args), base(spec.args))) conflict();
  return {
    same: isDeepStrictEqual(existing.args, spec.args),
    readOnly: existing.args.at(-1) === "--read-only",
    disabled: existing.enabled === false || existing.disabled === true,
  };
}
function duplicate(list: Record<string, unknown>, spec: Command) {
  for (const [name, other] of Object.entries(list)) {
    if (
      name !== key &&
      record(other) &&
      Array.isArray(other.args) &&
      other.args[0] === spec.args[0]
    )
      conflict();
  }
}
export function mcpJson(text: string, client: Client, spec: Command) {
  const root = json(text),
    servers = object(root.mcpServers);
  duplicate(servers, spec);
  const path = ["mcpServers", key];
  if (!Object.hasOwn(servers, key)) {
    const value = client === "claude-code" ? { type: "stdio", ...spec, env: {} } : spec;
    return { text: jsonEdit(text, path, value), present: false, readOnly: false, disabled: false };
  }
  const current = object(servers[key]);
  const state = match(current, spec);
  if (!state.same) text = jsonEdit(text, [...path, "args"], spec.args);
  return { text, present: true, ...state };
}
function toml(text: string) {
  try {
    const doc = parseTOML(text);
    const root = object(getStaticTOMLValue(doc));
    return { tables: doc.body[0].body, servers: object(root.mcp_servers), root };
  } catch {
    throw new Fault("rejected", invalid);
  }
}
export function mcpToml(text: string, spec: Command) {
  const { servers, tables, root } = toml(text);
  duplicate(servers, spec);
  const features = object(root.features);
  const hooksDisabled = features.hooks === false || features.codex_hooks === false;
  const old = servers[key];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  if (old === undefined) {
    const suffix = [
      "[mcp_servers." + key + "]",
      "command = " + JSON.stringify(spec.command),
      "args = " + JSON.stringify(spec.args),
      "",
    ].join(eol);
    const output = text + (text && !text.endsWith("\n") ? eol : "") + (text ? eol : "") + suffix;
    ensure(match(object(toml(output).servers[key]), spec).same, invalid);
    return { text: output, present: false, readOnly: false, disabled: false, hooksDisabled };
  }
  const state = match(object(old), spec);
  if (!state.same) {
    const table = tables.find(
      (t) => t.type === "TOMLTable" && isDeepStrictEqual(t.resolvedKey, ["mcp_servers", key]),
    );
    if (table?.type !== "TOMLTable") conflict();
    const pair = table.body.find((p) => isDeepStrictEqual(getStaticTOMLValue(p.key), ["args"]));
    if (!pair) conflict();
    const [start, end] = pair.value.range;
    if (text.slice(start, end).includes("#")) conflict();
    text = text.slice(0, start) + JSON.stringify(spec.args) + text.slice(end);
    ensure(match(object(toml(text).servers[key]), spec).same, invalid);
  }
  return { text, present: true, hooksDisabled, ...state };
}
