import { existsSync } from "node:fs";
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
  const metadataDirectory = checkout
    ? join(serverDirectory, "dist", "metadata")
    : join(root, "scripts", "metadata");
  const vocalDirectory = join(root, "scripts", "vocal-detect");
  return {
    root,
    webDirectory: join(root, "dist"),
    metadataDirectory,
    metadataExtension: checkout ? ".js" : ".mjs",
    metadataCredits: join(
      checkout ? schemaDirectory : metadataDirectory,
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
  return join(paths.metadataDirectory, name + paths.metadataExtension);
}
