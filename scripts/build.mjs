import { build } from "esbuild";
import { log } from "node:console";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";

// Separate bundles prevent the MCP transport and configuration code from
// becoming part of a short-lived Hook, even when both share read logic.
mkdirSync("dist", { recursive: true });
for (const name of ["hook", "mcp", "cli"]) {
  const file = "dist/" + name + ".js";
  const result = await build({
    entryPoints: ["src/" + name + ".ts"],
    outfile: file,
    format: "esm",
    platform: "node",
    target: "node26",
    bundle: true,
    packages: "external",
    external: name === "cli" ? ["./hook.js", "./mcp.js"] : [],
    metafile: true,
    write: false,
    legalComments: "none",
  });
  if (name === "hook") {
    const graph = Object.keys(result.metafile.inputs);
    const unexpected = graph.filter((path) =>
      /^(node_modules\/|src\/(cli|mcp|admin|settings|edit|history)[./])/.test(path),
    );
    const imports = Object.values(result.metafile.outputs).flatMap((o) => o.imports);
    for (const edge of imports) {
      if (edge.path.startsWith("node:")) continue;
      if (edge.kind === "dynamic-import" && edge.path === "js-yaml") continue;
      unexpected.push(edge.path);
    }
    if (unexpected.length) throw new Error("Heavy Hook dependency: " + unexpected.join(", "));
  }
  const bytes = result.outputFiles[0].contents;
  writeFileSync(file, bytes);
  chmodSync(file, 0o755);
  log(file, bytes.length + " B");
}
