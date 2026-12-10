import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  cpSync,
  existsSync,
  globSync,
  renameSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  publicRuntimeConfigPath,
  runtimeConfig,
} from "../dev/runtime-config.ts";

type ReleaseFile = { releasePath: string } & (
  | { source: string; entrypoint?: never }
  | { entrypoint: string; source?: never }
);
interface ServerPackage {
  version: string;
  dependencies: Record<string, string>;
}

const [target, ...extra] = process.argv.slice(2);
if (
  extra.length ||
  !target ||
  !path.resolve(target).startsWith(path.resolve("outputs") + path.sep)
)
  throw new Error("Package expects one destination within outputs");
if (existsSync(target))
  throw new Error(
    "Package destination must be new to avoid stale release files",
  );
const runtimePath = path.join("dist", publicRuntimeConfigPath);
if (!existsSync(runtimePath) || !existsSync("dist/index.html"))
  throw new Error("Run pnpm run build before packaging the ECS frontend");
if (!existsSync("apps/server/dist/main.js"))
  throw new Error("Run pnpm run build before packaging the ECS server");
mkdirSync("outputs", { recursive: true });
const scratch = mkdtempSync(path.join("outputs", ".ecs-deps-"));
try {
  // Keep the project install isolated. The release uses a physical, hoisted
  // tree so an archive built on Windows does not retain NTFS junctions.
  const deps = path.posix.join("outputs", path.basename(scratch), "deps");
  const args = [
    "pm",
    "--filter=@atlas/server",
    "deploy",
    "--prod",
    "--offline",
    "--config.node-linker=hoisted",
    deps,
  ];
  // The command line on Windows contains only fixed flags and our scratch name.
  const built =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/c", "pnpm " + args.join(" ")], {
          stdio: "inherit",
        })
      : spawnSync("pnpm", args, { stdio: "inherit" });
  if (built.error) throw built.error;
  if (built.status !== 0)
    throw new Error(
      "ECS dependency packaging failed. Run pnpm install --frozen-lockfile before packaging.",
    );
  const release = path.join(scratch, "release");
  mkdirSync(release);
  const modules = path.join(release, "node_modules");
  cpSync(path.join(deps, "node_modules"), modules, {
    recursive: true,
    verbatimSymlinks: true,
  });
  // Keep runtime modules, not bin shims (including transitive ones) or install state.
  const nestedBins = globSync("**/node_modules/.bin", { cwd: modules });
  for (const entry of [
    ".bin",
    ...nestedBins,
    ".modules.yaml",
    ".pnpm",
    ".pnpm-workspace-state-v1.json",
  ]) {
    rmSync(path.join(modules, entry), { recursive: true, force: true });
  }
  cpSync("dist", path.join(release, "dist"), { recursive: true });
  cpSync(path.join(deps, "dist"), path.join(release, "server/dist"), {
    recursive: true,
  });
  const runtimeFiles: ReleaseFile[] = JSON.parse(
    readFileSync("ops/ecs/release-files.json", "utf8"),
  );
  const safePath = (file: unknown): file is string =>
    typeof file === "string" &&
    file.length > 0 &&
    !path.posix.isAbsolute(file) &&
    !path.win32.isAbsolute(file) &&
    !file.split(/[\\/]/).some((part) => !part || part === "." || part === "..");
  for (const { source, entrypoint, releasePath } of runtimeFiles) {
    if (!safePath(entrypoint ?? source) || !safePath(releasePath))
      throw new Error(
        "Invalid release mapping: " + source + " → " + releasePath,
      );
    const destination = path.join(release, releasePath);
    if (existsSync(destination))
      throw new Error("Duplicate release path: " + releasePath);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (entrypoint !== undefined) {
      if (!existsSync(path.join(release, entrypoint)))
        throw new Error("Missing compiled entrypoint: " + entrypoint);
      const relative = path.posix.relative(
        path.posix.dirname(releasePath),
        entrypoint,
      );
      const specifier = relative.startsWith(".") ? relative : "./" + relative;
      writeFileSync(
        destination,
        `import {main} from ${JSON.stringify(specifier)};\nawait main(process.argv.slice(2));\n`,
      );
    } else cpSync(source, destination, { recursive: true });
  }
  writeFileSync(
    path.join(release, runtimePath),
    JSON.stringify(runtimeConfig("ecs")) + "\n",
  );
  const server: ServerPackage = JSON.parse(
    readFileSync("apps/server/package.json", "utf8"),
  );
  const dependencies = Object.fromEntries(
    Object.entries(server.dependencies).filter(
      ([, version]) => !version.startsWith("workspace:"),
    ),
  );
  writeFileSync(
    path.join(release, "package.json"),
    JSON.stringify(
      {
        name: "nicokara-atlas-ecs",
        version: server.version,
        private: true,
        type: "module",
        dependencies,
      },
      null,
      2,
    ),
  );
  mkdirSync(path.dirname(target), { recursive: true });
  renameSync(release, target);
  console.log(JSON.stringify({ target }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
