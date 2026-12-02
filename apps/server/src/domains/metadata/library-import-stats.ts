import type { LibraryData } from "../../modules/library/model.js";

// Count the committed business result, not temporary tag ordering during merge.
function normalized(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalized(item));
    return ["tagIds", "additionalIds", "aliases"].includes(key)
      ? items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : items;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          normalized((value as Record<string, unknown>)[key], key),
        ]),
    );
  return value;
}
export function finalImportUpdates(before: LibraryData, after: LibraryData) {
  const changes = (kind: "tracks" | "versions") => {
    const old = new Map(before[kind].map((item) => [item.id, item]));
    return after[kind].flatMap((item) => {
      const prior = old.get(item.id);
      if (!prior) return [];
      const fields = [
        ...new Set([...Object.keys(prior), ...Object.keys(item)]),
      ].filter(
        (key) =>
          JSON.stringify(
            normalized((prior as unknown as Record<string, unknown>)[key], key),
          ) !==
          JSON.stringify(
            normalized((item as unknown as Record<string, unknown>)[key], key),
          ),
      );
      return fields.length ? [{ id: item.id, fields }] : [];
    });
  };
  const trackChanges = changes("tracks"),
    versionChanges = changes("versions");
  return {
    updatedTracks: trackChanges.length,
    updatedVersions: versionChanges.length,
    trackChanges,
    versionChanges,
  };
}
