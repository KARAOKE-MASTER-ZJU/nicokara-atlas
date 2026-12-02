import { spawnSync } from "node:child_process";
import type { SpawnSyncOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureWorkspaceDependencies } from "./workspace-deps.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

export function buildSharedPackages() {
  ensureWorkspaceDependencies();
  // A pnpm package script publishes fresh files to injected workspace consumers.
  const args = ["-r", "--filter=@atlas/bilibili...", "run", "build"];
  const options: SpawnSyncOptions = { cwd: root, stdio: "inherit" };
  const result =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/c", "pnpm " + args.join(" ")], options)
      : spawnSync("pnpm", args, options);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Shared workspace packages did not build.");
}
