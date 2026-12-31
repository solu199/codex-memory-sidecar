// Loaded only by the test child. Count work, never log paths or contents.
import process from "node:process";
import child from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { isAbsolute } from "node:path";
const calls = { git: [], markdown: 0, packages: [] };
const spawn = child.spawnSync,
  read = fs.readFileSync;
child.spawnSync = (exe, args, options) => {
  calls.git.push({
    absolute: isAbsolute(exe),
    shell: options.shell,
    quote: args[0] === "-c" && args[1] === "core.quotepath=false",
    batch: ["rev-parse", "--git-common-dir", "--show-toplevel", "--absolute-git-dir", "HEAD"].every(
      (x) => args.includes(x),
    ),
  });
  return spawn(exe, args, options);
};
fs.readFileSync = (file, ...args) => {
  if (typeof file === "string" && /\.md$/i.test(file)) calls.markdown++;
  return read(file, ...args);
};
syncBuiltinESMExports();
registerHooks({
  resolve(specifier, ctx, next) {
    if (!/^(node:|file:|[./])/.test(specifier)) calls.packages.push(specifier);
    return next(specifier, ctx);
  },
});
process.on("exit", () => fs.writeFileSync(2, JSON.stringify(calls)));
