import type { DirectoryRow, FujiId } from "./fuji-source.js";
import { labels } from "../domains/metadata/rules/fuji-labels.js";
import { excludedFujiSongIds } from "../domains/metadata/rules/fuji-policy.js";

// Reviewed against /music credits and shared releases on 2026-10-13.
// Titles alone are never evidence that two source IDs represent one work.
export const duplicateWorks = Object.freeze([
  {
    canonical: "3484",
    duplicate: "7938",
    title: "アクセルレーション",
    musicType: "as",
  },
  {
    canonical: "3506",
    duplicate: "8065",
    title: "Large Size Party",
    musicType: "as",
  },
]);
export function planDirectory(list: DirectoryRow[], excluded: FujiId[] = []) {
  const skip = new Set([...excluded.map(String), ...excludedFujiSongIds]),
    byId = new Map<string, DirectoryRow>();
  for (const row of list) {
    if (!Object.hasOwn(labels, row.music_type) || skip.has(String(row.song_id)))
      continue;
    const id = String(row.song_id),
      existing = byId.get(id);
    if (
      existing &&
      (existing.name !== row.name || existing.music_type !== row.music_type)
    )
      throw Error(`Conflicting Fuji source ID: ${id}`);
    byId.set(id, row);
  }
  const merged = [];
  for (const rule of duplicateWorks) {
    const canonical = byId.get(rule.canonical),
      duplicate = byId.get(rule.duplicate);
    if (!canonical || !duplicate) continue; // Never discard the sole surviving source entry.
    if (
      [canonical, duplicate].some(
        (row) => row.name !== rule.title || row.music_type !== rule.musicType,
      )
    )
      throw Error(`Reviewed Fuji identity changed: ${rule.duplicate}`);
    byId.delete(rule.duplicate);
    merged.push({ ...rule });
  }
  const directory = [...byId.values()].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  );
  const names = new Map<
    string,
    { songId: string; title: string; musicType: string }[]
  >();
  for (const row of directory) {
    const name = row.name.normalize("NFKC").trim().toLowerCase();
    if (!names.has(name)) names.set(name, []);
    names.get(name)!.push({
      songId: String(row.song_id),
      title: row.name,
      musicType: row.music_type,
    });
  }
  const nameCollisions = [...names.values()].filter((rows) => rows.length > 1);
  return { directory, merged, nameCollisions, excludedIds: [...skip] };
}
