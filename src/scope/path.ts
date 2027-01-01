import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { unbound } from "../core/protocol.js";

export function localAbsolute(path: string): boolean {
  return (
    isAbsolute(path) &&
    !/^[\\/]{2}|\p{Cc}/u.test(path) &&
    (process.platform !== "win32" || /^[a-zA-Z]:[\\/]/.test(path))
  );
}
export function slash(path: string) {
  return process.platform === "win32"
    ? path.replaceAll("\\", "/").replace(/^[a-z]:/, (v) => v.toUpperCase())
    : path;
}
export function real(path: string) {
  return slash(realpathSync.native(path));
}
export function directory(path: string) {
  if (!localAbsolute(path)) unbound();
  try {
    const canonical = real(path);
    if (!localAbsolute(canonical) || !statSync(canonical).isDirectory()) unbound();
    return canonical;
  } catch {
    return unbound();
  }
}
// Resolve a proposed destination through its deepest existing ancestor.
// Broken links are never safe destinations for a new Vault or state directory.
export function plannedDir(path: string): string {
  const p = resolve(path);
  if (!localAbsolute(p)) unbound();
  if (lstatSync(p, { throwIfNoEntry: false })) return directory(p);
  const parent = dirname(p);
  if (parent === p) unbound();
  return slash(join(plannedDir(parent), basename(p)));
}
export function contains(root: string, path: string) {
  return root === path || path.startsWith(root.endsWith("/") ? root : root + "/");
}
export function overlaps(a: string, b: string) {
  return contains(a, b) || contains(b, a);
}
// Fast negative filter only. The Git common directory decides membership.
export function nearestTree(path: string): string | undefined {
  let p = path;
  while (true) {
    if (existsSync(join(p, ".git"))) return slash(p);
    const up = dirname(p);
    if (up === p) return;
    p = up;
  }
}
export function plainDirectory(root: string, ...parts: string[]) {
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const item = lstatSync(current, { throwIfNoEntry: false });
    if (!item || item.isSymbolicLink() || !item.isDirectory()) return;
  }
  const resolved = real(current);
  if (contains(root, resolved)) return resolved;
}
export function relativeSource(path: string) {
  return (
    path.length > 0 &&
    path.length <= 1024 &&
    !/[:\\\0\r\n#]/.test(path) &&
    path.split("/").every((p) => p !== "" && p !== "." && p !== "..")
  );
}
