import { createHash, randomBytes } from "node:crypto";

export function hash(input: string | Uint8Array) {
  return createHash("sha256").update(input).digest("hex");
}
export function token() {
  return "ctx_" + randomBytes(6).toString("hex");
}
export function digest(text: string) {
  return hash(text.replaceAll("\r\n", "\n")).slice(0, 12);
}
export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
}
export function clip(text: string, max: number) {
  if (Buffer.byteLength(text) <= max) return text;
  if (max < 3) return "";
  let bytes = 3;
  let end = 0;
  for (const letter of text) {
    bytes += Buffer.byteLength(letter);
    if (bytes > max) break;
    end += letter.length;
  }
  return text.slice(0, end) + "…";
}
export function line(text: string) {
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}
export function cmp(a: string, b: string) {
  return a < b ? -1 : a === b ? 0 : 1;
}
