import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The module sits directly under the server build directory in both layouts.
const serverDirectory = resolve(fileURLToPath(new URL("../", import.meta.url)));

function checkoutRoot() {
  for (
    let directory = dirname(serverDirectory);
    ;
    directory = dirname(directory)
  ) {
    if (
      join(directory, "apps", "server") === serverDirectory &&
      existsSync(join(directory, "pnpm-workspace.yaml"))
    )
      return directory;
    if (directory === dirname(directory)) return undefined;
  }
}

export function resolveRuntimePaths() {
  const checkout = checkoutRoot();
  const root = checkout ?? dirname(serverDirectory);
  const schemaDirectory = checkout
    ? join(serverDirectory, "resources")
    : serverDirectory;
  const vocalDirectory = join(root, "scripts", "vocal-detect");
  return {
    root,
    webDirectory: join(root, "dist"),
    checkoutRoot: checkout,
    metadataCredits: join(
      checkout ? schemaDirectory : join(root, "scripts", "metadata"),
      "bandori-moegirl-original-credits.json",
    ),
    schema: join(schemaDirectory, "schema.sql"),
    metadataSchema: join(schemaDirectory, "metadata-schema.sql"),
    vocalEntrypoint: join(vocalDirectory, "try_panns.py"),
    vocalPolicy: join(vocalDirectory, "panns-policy.json"),
  };
}

export function metadataEntrypoint(
  name: string,
  paths = resolveRuntimePaths(),
) {
  const releasePath = "scripts/metadata/" + name + ".mjs";
  if (!paths.checkoutRoot) return join(paths.root, releasePath);
  // Workspace builds and release wrappers run the same module. Read the packager's
  // projection here so moving a source entry only needs one path update.
  const manifest: { releasePath: string; entrypoint?: string }[] = JSON.parse(
    readFileSync(
      join(paths.checkoutRoot, "ops/ecs/release-files.json"),
      "utf8",
    ),
  );
  const entry = manifest.find(
    (file) => file.releasePath === releasePath,
  )?.entrypoint;
  if (!entry) throw new Error("Unknown metadata entrypoint: " + name);
  return join(paths.checkoutRoot, "apps", entry);
}
