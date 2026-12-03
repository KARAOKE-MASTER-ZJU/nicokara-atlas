import type { CatalogSnapshot } from "@/domain/catalog/model.ts";

export function baselineVersion(raw: string | null): string | null {
  try {
    const baseline: unknown = JSON.parse(raw ?? "null");
    return baseline &&
      typeof baseline === "object" &&
      "version" in baseline &&
      typeof baseline.version === "string"
      ? baseline.version
      : null;
  } catch {
    return null;
  }
}

// A dirty tuple owns its existing server base, even if an older client saved only the version.
export function baselineForLocalSave(
  raw: string | null,
  wasDirty: boolean,
  version: string | null,
  previous: CatalogSnapshot,
) {
  if (wasDirty) return raw;
  return version ? JSON.stringify({ version, data: previous }) : raw;
}
