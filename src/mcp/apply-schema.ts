import { z } from "zod";
import { kinds, idPattern, revisionPattern, ensure, Fault } from "../core/protocol.js";
import { scopeFields } from "./schema.js";
import { containsLikelySecret } from "../secret-detection.js";

const line = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n\0]+$/);
const body = z
  .string()
  .min(1)
  .refine((v) => !!v.trim() && !v.includes("\0"));
const id = z.string().regex(idPattern),
  revision = z.string().regex(revisionPattern);
const request = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const strings = z.array(line);
const kind = z.enum(kinds);
const lists = z.strictObject({ aliases: strings.optional(), tags: strings.optional() });
const set = z.strictObject({
  memory_kind: kind.optional(),
  memory_topic: line.optional(),
  memory_status: z.enum(["active", "review"]).optional(),
  memory_pin: z.boolean().optional(),
  memory_from: line.nullable().optional(),
  memory_until: line.nullable().optional(),
  sources: strings.optional(),
});
const edit = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("frontmatter"),
    set: set.optional(),
    add: lists.optional(),
    remove: lists.optional(),
  }),
  z.strictObject({ op: z.literal("replace"), before: body, after: body, heading: line.optional() }),
  z.strictObject({
    op: z.literal("append_section"),
    text: body,
    heading: line.optional(),
    create_if_missing: z.boolean().optional(),
  }),
]);
const brief = line.refine((v) => Buffer.byteLength(v) <= 144);
export const applySchema = z.strictObject({
  ...scopeFields,
  request_id: request
    .optional()
    .describe("同じ変更の再送では同じ値を使う。別の変更には新しい値を使う。"),
  action: z.enum(["create", "update", "merge", "retire", "verify", "handoff"]),
  scope: z.enum(["project", "shared"]).optional(),
  reason: line
    .optional()
    .describe("handoff 以外で必須。review へ移す場合は保留の理由と次の確認点。"),
  id: id.optional(),
  revision: revision.optional().describe("既存ノートは同じ接続で memory_read した全文の版。"),
  title: line.optional(),
  kind: kind.optional(),
  body: body.optional().describe("create は title、kind と H1 を含めない本文を指定。"),
  sources: strings
    .optional()
    .describe("作成・撤回の出典。相対パス、文書.md#見出し、原則なら同じ範囲の事例 note:n_… 等。"),
  edits: z
    .array(edit)
    .min(1)
    .optional()
    .describe(
      "update、merge は一意な置換、節への追記、属性差分。保留は frontmatter.set.memory_status を review にする。",
    ),
  ensure_id: z
    .literal(true)
    .optional()
    .describe("update で初回 ID だけを付けるときに edits の代わりに指定。"),
  others: z
    .array(z.strictObject({ id, revision }))
    .min(1)
    .optional()
    .describe("merge で id に統合する元ノート。全件を事前に全文取得。"),
  done: brief.optional(),
  unknown: brief.optional(),
  next: brief.optional(),
  until: line.optional(),
  withdraw: request
    .optional()
    .describe(
      "明示された handoff の取り下げ。done、unknown、next の代わりに元の request_id を指定。",
    ),
});
export type Apply = z.infer<typeof applySchema>;
export type Edit = z.infer<typeof edit>;

function sensitive(input: unknown): boolean {
  if (typeof input === "string") return containsLikelySecret(input);
  return input !== null && typeof input === "object" && Object.values(input).some(sensitive);
}
export function validateApply(data: unknown): Apply {
  const result = applySchema.safeParse(data);
  if (!result.success) throw new Fault("rejected", "入力の形式、項目と長さを確認してください。");
  const a = result.data;
  const allowed = {
    create: ["title", "kind", "body", "sources", "edits"],
    update: ["id", "revision", "edits", "ensure_id"],
    merge: ["id", "revision", "edits", "others"],
    verify: ["id", "revision"],
    retire: ["id", "revision", "sources"],
    handoff: a.withdraw ? ["withdraw"] : ["done", "unknown", "next", "until"],
  };
  const fields = [
    "action",
    "context",
    "workspace_path",
    "request_id",
    ...(a.action === "handoff" ? [] : ["scope", "reason"]),
    ...allowed[a.action],
  ];
  ensure(
    Object.keys(a).every((k) => fields.includes(k)),
    "操作に対応しない項目があります。",
  );
  ensure(!sensitive(a), "秘密候補は記録できません。");
  if (a.action === "handoff") {
    ensure(
      a.withdraw || (a.done && a.unknown && a.next),
      "完了、未確認、次の一手を1行ずつ指定してください。",
    );
    return a;
  }
  ensure(a.reason, "変更の理由を指定してください。");
  if (a.action === "create") {
    ensure(
      a.title && a.kind && a.body && !/^ {0,3}#(?:\s|$)/.test(a.body),
      "題名、種類、H1を除く本文が必要です。",
    );
    ensure(!a.edits?.some((e) => e.op !== "frontmatter"), "作成時は属性の指定だけが可能です。");
  } else {
    ensure(a.id && a.revision, "対象の ID と読取版が必要です。");
    if (a.action === "update")
      ensure(Boolean(a.edits) !== Boolean(a.ensure_id), "差分または ID 付与を指定してください。");
    if (a.action === "merge") ensure(a.others && a.edits, "統合元と差分が必要です。");
  }
  return a;
}
