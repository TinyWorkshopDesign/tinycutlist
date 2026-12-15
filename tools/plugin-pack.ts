// Builds the plugin and packs it as the file a release carries for Hew's
// plugin list: dist/tinycutlist-<version>.hewplugin, a zip with no
// compression and hew-plugin.json at its top level (hew3d/catalog,
// PUBLISHING.md). The version is package.json's, which plugin-build also
// writes into the manifest. Attach the file to a GitHub release (not a draft
// or a pre-release); .github/workflows/publish-plugin.yml publishes it.
//
//   node tools/plugin-pack.ts

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(version) || version === "0.0.0") {
  console.error(`plugin-pack: package.json's version is ${version}; a published version needs a real X.Y.Z.`);
  process.exit(1);
}

const dir = join(root, "dist", "plugin");
const run = (cmd: string, args: string[], cwd = root) => {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(process.execPath, [join(root, "tools", "plugin-build.ts")]);

const manifest = JSON.parse(readFileSync(join(dir, "hew-plugin.json"), "utf8"));
if (manifest.version !== version) throw new Error(`plugin-pack: the manifest says ${manifest.version}, package.json ${version}`);

const file = join(root, "dist", `tinycutlist-${version}.hewplugin`);
rmSync(file, { force: true });
// -0 stores without compression, -X leaves out macOS's extra attributes
run("zip", ["-0", "-X", "-q", "-r", file, ".", "-x", ".*", "-x", "*/.*"], dir);
console.log(`plugin-pack: ${file} (${(statSync(file).size / 1048576).toFixed(1)} MB)`);
