import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSharedPackages } from "./dev/build-packages.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

export function buildServer({ check = false } = {}) {
  buildSharedPackages();
  if (!check)
    rmSync(new URL("../apps/server/dist/", import.meta.url), {
      recursive: true,
      force: true,
    });
  const result = spawnSync(
    process.execPath,
    [
      "apps/server/node_modules/typescript/bin/tsc",
      "-p",
      "apps/server/tsconfig.json",
      ...(check ? ["--noEmit"] : []),
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

if (import.meta.main) buildServer({ check: process.argv.includes("--check") });
