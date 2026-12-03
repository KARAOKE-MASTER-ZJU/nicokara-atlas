import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSharedPackages } from "./dev/build-packages.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const project = "apps/server/tsconfig.json";

function runNode(args: string[]) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

export function buildServer({ check = false } = {}) {
  buildSharedPackages();
  if (!check)
    rmSync(new URL("../apps/server/dist/", import.meta.url), {
      recursive: true,
      force: true,
    });
  runNode([
    "apps/server/node_modules/typescript/bin/tsc",
    "-p",
    project,
    ...(check ? ["--noEmit"] : []),
  ]);
  if (!check)
    runNode([
      "apps/server/node_modules/tsc-alias/dist/bin/index.js",
      "-p",
      project,
    ]);
}

if (import.meta.main) buildServer({ check: process.argv.includes("--check") });
