import type { FileEdit } from "./paths.js";

interface Target {
  id: string;
  title: string;
  path: string;
  before?: string;
  after?: string;
}
export function changeRecord(
  scope: string,
  change: string,
  now: number,
  by: string,
  action: string,
  reason: string,
  targets: Target[],
  sources: string[] = [],
): FileEdit {
  const path = scope + "/Changes/" + change + ".md";
  const after = [
    "# " + change + "　" + action,
    "",
    new Date(now).toISOString() + "　" + by,
    "",
    reason,
    "",
    ...targets.map(
      (t) =>
        "- [[" +
        t.path.slice(0, -3) +
        "|" +
        t.title +
        "]]　" +
        t.id +
        "　" +
        (t.before ?? "—") +
        " → " +
        (t.after ?? "—"),
    ),
    ...(sources.length ? ["", "根拠　" + sources.join("、")] : []),
    "",
  ].join("\n");
  return { path, before: null, after };
}
