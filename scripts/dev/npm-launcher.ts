import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const root = fileURLToPath(new URL("../../", import.meta.url));
const nodeDirectory = path.dirname(process.execPath);
const cli = [
  process.env.NICOKARA_NPM_CLI,
  path.join(nodeDirectory, "node_modules/npm/bin/npm-cli.js"),
  path.join(nodeDirectory, "../lib/node_modules/npm/bin/npm-cli.js"),
  path.join(root, ".tools/npm/bin/npm-cli.js"),
].find((candidate) => candidate && existsSync(candidate));
if (!cli)
  throw new Error(
    "npm not found. Install the standard Node.js 24 distribution (includes npm), or set NICOKARA_NPM_CLI.",
  );
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
