import type { DirectoryRow, FujiId } from "./types.js";

// Source directory music_type determines the eight approved track labels.
// Recording units and live casts never determine this classification.
export const labels: Readonly<Record<string, string | undefined>> =
  Object.freeze({
    "876": "876",
    as: "765AS",
    sidem: "SideM",
    joint: "アイマス合同",
    sc: "シャイニーカラーズ",
    cg: "シンデレラガールズ",
    ml: "ミリオンライブ！",
    gakuen: "学園アイドルマスター",
  });

// User selection on 2026-10-13: keep CG Message (194), exclude SC Message (5728).
// This is an explicit library scope choice, not a same-composition assertion.
export const excludedFujiSongIds = new Set(["5728"]);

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
/** 按已审核的来源 ID 对去重。两条记录都存在且歌名、分类仍与核对时一致，才移除重复那条。 */
function mergeReviewedDuplicates(byId: Map<string, DirectoryRow>) {
  const merged = [];
  for (const rule of duplicateWorks) {
    const canonical = byId.get(rule.canonical);
    const duplicate = byId.get(rule.duplicate);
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
  return merged;
}
function findTitleCollisions(directory: DirectoryRow[]) {
  const names = new Map<
    string,
    { songId: string; title: string; musicType: string }[]
  >();
  for (const row of directory) {
    const name = row.name.normalize("NFKC").trim().toLowerCase();
    const matches = names.get(name) ?? [];
    matches.push({
      songId: String(row.song_id),
      title: row.name,
      musicType: row.music_type,
    });
    names.set(name, matches);
  }
  return [...names.values()].filter((rows) => rows.length > 1);
}
/** 根据收录范围筛选来源目录，合并人工确认过的重复 ID，另列同名曲供核对。 */
export function planDirectory(list: DirectoryRow[], excluded: FujiId[] = []) {
  const skip = new Set([...excluded.map(String), ...excludedFujiSongIds]);
  const byId = new Map<string, DirectoryRow>();
  for (const row of list) {
    if (!Object.hasOwn(labels, row.music_type) || skip.has(String(row.song_id)))
      continue;
    const id = String(row.song_id);
    const existing = byId.get(id);
    if (
      existing &&
      (existing.name !== row.name || existing.music_type !== row.music_type)
    )
      throw Error(`Conflicting Fuji source ID: ${id}`);
    byId.set(id, row);
  }
  const merged = mergeReviewedDuplicates(byId);
  const directory = [...byId.values()].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  );
  return {
    directory,
    merged,
    nameCollisions: findTitleCollisions(directory),
    excludedIds: [...skip],
  };
}
