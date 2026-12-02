import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";
const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const steps = [
  ["scripts/build-server.ts"],
  ["node_modules/typescript/bin/tsc", "-b"],
  [
    "apps/web/node_modules/vue-tsc/bin/vue-tsc.js",
    "--noEmit",
    "-p",
    "apps/web/tsconfig.app.json",
  ],
  ["apps/web/node_modules/vite/bin/vite.js", "build", "apps/web"],
];
for (const args of steps) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
