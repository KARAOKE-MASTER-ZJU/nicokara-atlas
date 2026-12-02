import { createHash } from "node:crypto";

// These IDs appear in the library and in on-disk cache filenames. Hash the JSON
// array of parts even for a single URL so previously collected data still resolves.
export function key(...parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 32);
}
