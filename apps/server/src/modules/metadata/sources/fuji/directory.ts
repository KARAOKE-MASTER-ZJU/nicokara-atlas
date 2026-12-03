import type { DirectoryRow, FujiId } from "./types.js";

// 仅由来源目录的 music_type 决定的 8 个准入系列标签（不按唱片组合或演出阵容反推）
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

// 收录范围约定（2026-10-13）：保留 CG《Message》(194)，排除 SC《Message》(5728)（属曲库选收口径，非同曲断言）
export const excludedFujiSongIds = new Set(["5728"]);

// 已结合 /music 署名与共同发行记录核实的同曲重复 ID 对（仅凭歌名不可自动判重）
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

/**
 * 按已人工审核的重复 ID 对移除重复条目（仅当双边同在且歌名、分类与核对时完全一致才去重）
 * @param byId 按 song_id 索引的目录映射（原地删除重复项）
 * @returns 本次实际执行合并的规则列表
 */
function mergeReviewedDuplicates(byId: Map<string, DirectoryRow>) {
  const merged = [];
  for (const rule of duplicateWorks) {
    const canonical = byId.get(rule.canonical);
    const duplicate = byId.get(rule.duplicate);
    // 任意一侧缺失时不删除，避免误丢唯一留存记录
    if (!canonical || !duplicate) continue;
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

/**
 * 按 NFKC 小写标题检测目录中仍存在的同名曲目分组，供人工核查
 * @param directory 筛选去重后的目录行列表
 * @returns 包含两条及以上记录的同名分组列表
 */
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

/**
 * 按准入系列与排除列表筛选 Fuji 原始目录，合并已核实的重复 ID，并输出同名碰撞清单
 * @param list Fuji list?type=music 原始目录数组
 * @param excluded 额外排除的歌曲 ID 列表
 * @returns 排序后的待采集目录、已合并重复项、同名碰撞与排除 ID 列表
 */
export function planDirectory(list: DirectoryRow[], excluded: FujiId[] = []) {
  const skip = new Set([...excluded.map(String), ...excludedFujiSongIds]);
  const byId = new Map<string, DirectoryRow>();
  // 过滤不在 8 个准入系列内或处于排除名单的曲目，并校验同 ID 无冲突定义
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
  // 合并已核实的重复 ID 对并按 song_id 数值升序输出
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
