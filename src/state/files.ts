import {
  rmdirSync as rmdir,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { Fault } from "../core/protocol.js";
import { token } from "../core/text.js";

export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + token() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function readOptional<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return;
  }
}

// Only for short-lived disposable session state and setup. No Vault data
// is ever written while holding a session lock.
export async function exclusive<T>(
  lock: string,
  work: () => T | Promise<T>,
  wait = 150,
): Promise<T> {
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const start = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const stat = statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > 60_000) {
        const owner = readOptional<{ pid: number }>(lock + "/owner.json");
        if (owner && Number.isInteger(owner.pid)) {
          let alive = true;
          try {
            process.kill(owner.pid, 0);
          } catch (e) {
            alive = (e as NodeJS.ErrnoException).code !== "ESRCH";
          }
          if (!alive) {
            rmSync(lock + "/owner.json", { force: true });
            try {
              rmdir(lock);
            } catch {
              /* raced */
            }
            continue;
          }
        }
      }
      if (Date.now() - start >= wait) throw new Fault("busy", "別の処理を実行中です。");
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
  }
  try {
    writeFileSync(lock + "/owner.json", JSON.stringify({ pid: process.pid }), {
      flag: "wx",
      mode: 0o600,
    });
    return await work();
  } finally {
    rmSync(lock + "/owner.json", { force: true });
    rmdir(lock);
  }
}
