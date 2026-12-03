import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { buildServer } from "./build-server.ts";

// Only source directories are searched: outputs/ can contain entire old checkouts.
const manualChecks = new Map([
  [
    "apps/server/test/integration.check.mjs",
    "Dedicated PostgreSQL integration database",
  ],
  ["tests/integration/local-start.check.mjs", "pnpm run test:local"],
  [
    "scripts/metadata/fuji-output.check.mjs",
    "Locally collected historical metadata output",
  ],
  [
    "scripts/metadata/fuji-original-credits.check.mjs",
    "Locally collected historical metadata output",
  ],
]);
function discover(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory())
      return ["legacy", "dist", "node_modules"].includes(entry.name)
        ? []
        : discover(file);
    return entry.name.endsWith(".check.mjs") && !manualChecks.has(file)
      ? [file]
      : [];
  });
}
const files = [
  "scripts",
  "apps/server/test",
  "apps/worker",
  "packages/bilibili/test",
  "tests",
]
  .flatMap(discover)
  .sort();
for (const file of files) {
  if (!/from ['"]node:test['"]/.test(readFileSync(file, "utf8"))) {
    throw new Error(
      `Classify standalone check before running it automatically: ${file}`,
    );
  }
}
console.log(
  `Running ${files.length} offline test files from source directories.`,
);
if (process.argv.includes("--list")) console.log(files.join("\n"));
else {
  buildServer();
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./tests/helpers/web-source-alias.mjs",
      "--test",
      "--test-timeout=30000",
      ...files,
    ],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
