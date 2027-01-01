export const clients = ["codex", "claude-code", "antigravity"] as const;
export type Client = (typeof clients)[number];
export function isClient(value: unknown): value is Client {
  return clients.some((c) => c === value);
}
export const kinds = ["decision", "lesson", "fact", "preference", "principle"] as const;
export type Kind = (typeof kinds)[number];
export const idPattern = /^(?:n_[a-z0-9]{8}|tmp_[a-f0-9]{8})$/;
export const contextPattern = /^ctx_[0-9a-f]{12}$/;
export const revisionPattern = /^rev_[0-9a-f]{12}$/;
export const HOOK_BYTES = 3_000;
export const LIST_BYTES = 16_384;
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export const statuses = [
  "scope_unbound",
  "unavailable",
  "not_available",
  "rejected",
  "changed",
  "too_large",
  "busy",
  "conflict",
  "recovery_required",
] as const;
export class Fault extends Error {
  constructor(
    readonly status: (typeof statuses)[number],
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Fault("rejected", message);
}
export function unbound(): never {
  throw new Fault("scope_unbound", "登録・作業場所・権限または参照を確認してください。");
}
export function unavailable(): never {
  throw new Fault("unavailable", "保管先または設定を確認してください。");
}
