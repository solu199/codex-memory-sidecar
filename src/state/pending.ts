import { existsSync } from "node:fs";
import { join } from "node:path";
import { Fault } from "../core/protocol.js";
import type { Binding } from "../scope/binding.js";
import { readOptional } from "./files.js";

export const pendingPath = (home: string) => join(home, "pending.json");
export function readable(b: Binding) {
  const path = pendingPath(b.settings.home);
  if (!existsSync(path)) return;
  const data = readOptional<{ scope: string }>(path);
  if (
    !data?.scope ||
    data.scope === "Projects/" + b.project.id ||
    (data.scope === "Shared" && b.project.shared_read)
  )
    throw new Fault(
      "recovery_required",
      "未確定の変更があります。doctor で状態を確認してください。",
    );
}
