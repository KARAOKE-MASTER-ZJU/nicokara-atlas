import type { PoolClient } from "pg";
import {
  append as appendImportedTrack,
  sourceTrack,
} from "@atlas/shared/rules/import-review";
import {
  lockLibrary,
  replaceLockedLibrary,
} from "@/modules/library/repository.js";
import { validateLibrary } from "@/modules/library/model.js";
import type { LibraryData, LibraryTag } from "@/modules/library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "@/modules/library/tags.js";
import { finalImportUpdates } from "@/modules/metadata/storage/import-stats.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import {
  applyLlLibraryPolicy,
  bigBangSourceBindings,
  excludedLlSongs,
} from "@/modules/metadata/reconcile/llfans-fuji.js";
import { hasSourceId } from "@/modules/metadata/reconcile/merge.js";
import { persistReconciliation } from "@/modules/metadata/reconcile/references.js";
import { splitLlFansSingers, llFansSingerKey } from "./credits.js";

// LL-Fans 选版后待导入主曲库的最小歌曲结构
export interface LlSong {
  song_id: string;
  title: string;
  series: { id: string | number; name: string | null }[];
  performer: { name: string };
}
type Overrides = { song_id: string; field: string }[];

/**
 * 在标签列表中创建或原地更新指定 ID 的来源标签
 * @param tags 曲库标签列表
 * @param id 标签 ID
 * @param name 标签名称
 * @param category 标签分类
 * @param scope 标签作用域
 * @returns 标签 ID
 */
function sourceTag(
  tags: LibraryTag[],
  id: string,
  name: string,
  category: string,
  scope: LibraryTag["scope"],
): string {
  const existing = tags.find((tag) => tag.id === id);
  if (existing) Object.assign(existing, { name, category, scope });
  else tags.push({ id, name, category, scope, aliases: [], status: "active" });
  return id;
}

/**
 * 按 LL-Fans 选版结果新增或增量更新曲目，并尊重用户手工修改过的歌名
 * @param library 曲库草稿
 * @param song 本次选中的 LL 歌曲
 * @param previous 上次同步记录的同曲快照（用于区分人工修改与来源更新）
 * @param project Love Live! 企划标签 ID
 * @param overrides 人工覆盖冲突记录列表
 * @returns 曲库中对应的曲目及是否为新增标记
 */
function updateTrack(
  library: LibraryData,
  song: LlSong,
  previous: LlSong | undefined,
  project: string,
  overrides: Overrides,
) {
  const id = "llfans:track:" + song.song_id;
  const series = song.series.map((item) =>
    sourceTag(
      library.tags,
      "llfans:series:" + item.id,
      item.name!,
      "系列与组合",
      "track",
    ),
  );
  const existing = sourceTrack(library, id);
  if (!existing) {
    const track = appendImportedTrack(library, {
      id,
      title: song.title,
      aliases: [],
      note: "",
      tagIds: [project, ...series],
    });
    return { track, added: true };
  }
  // 若曲库当前标题与上次来源快照不一致，视为人工编辑，保留用户标题并登记覆盖记录
  if (!previous || existing.title === previous.title)
    existing.title = song.title;
  else if (existing.title !== song.title)
    overrides.push({ song_id: song.song_id, field: "title" });
  existing.tagIds = [
    ...new Set([
      ...existing.tagIds.filter((id) => !id.startsWith("llfans:series:")),
      project,
      ...series,
    ]),
  ];
  return { track: existing, added: false };
}

/**
 * 将 LL-Fans 署名拆分并映射为曲库中的演唱者标签 ID（优先复用已有同名标签）
 * @param library 曲库草稿
 * @param displayName 来源署名文本
 * @returns 演唱者标签 ID 列表
 */
function performerTags(library: LibraryData, displayName: string): string[] {
  return splitLlFansSingers(displayName).map((name) => {
    const matching = library.tags.find(
      (tag) =>
        tag.scope === "songVersion" &&
        tag.category === "performer" &&
        tag.name === name,
    );
    return (
      matching?.id ||
      sourceTag(
        library.tags,
        "performer-llfans:" + llFansSingerKey(name),
        name,
        "performer",
        "songVersion",
      )
    );
  });
}

/**
 * 将选出的演唱者写入稳定的版本 ID（llfans:selected:<song_id>），避免来源换版导致已挂视频断链
 * @param library 曲库草稿
 * @param trackId 所属曲目 ID
 * @param song 本次选中的 LL 歌曲
 * @param previous 上次同步的同曲快照
 * @param overrides 人工覆盖冲突记录列表
 * @returns 是否新增了版本记录
 */
function updateVersion(
  library: LibraryData,
  trackId: string,
  song: LlSong,
  previous: LlSong | undefined,
  overrides: Overrides,
): boolean {
  const id = "llfans:selected:" + song.song_id;
  const version = library.versions.find((item) => hasSourceId(item, id));
  const name = song.performer.name;
  const singers = performerTags(library, name);
  if (!version) {
    library.versions.push({
      id,
      trackId,
      displayName: name,
      note: "",
      tagIds: singers,
    });
    return true;
  }
  // 未被人工修改过署名时同步更新展示名与演唱者标签，否则保留人工版本并登记覆盖
  if (!previous || version.displayName === previous.performer.name) {
    version.displayName = name;
    const nonPerformers = version.tagIds.filter(
      (id) =>
        library.tags.find((tag) => tag.id === id)?.category !== "performer",
    );
    version.tagIds = [...new Set([...nonPerformers, ...singers])];
  } else if (version.displayName !== name) {
    overrides.push({ song_id: song.song_id, field: "performer" });
  }
  return false;
}

/**
 * 仅在 LL 曲目原本占据的槽位内按来源数字 ID 升序重排，不打乱其他企划曲目的位置
 * @param tracks 曲库曲目列表
 * @returns 局部重排后的曲目列表
 */
function sortLlTracks(tracks: LibraryData["tracks"]) {
  const belongsToLl = (track: LibraryData["tracks"][number]) =>
    /^llfans:track:\d+$/.test(track.id);
  const ordered = tracks
    .filter(belongsToLl)
    .sort(
      (a, b) => Number(a.id.split(":").at(-1)) - Number(b.id.split(":").at(-1)),
    );
  let next = 0;
  return tracks.map((track) => (belongsToLl(track) ? ordered[next++] : track));
}

/**
 * 在内存中将 LL-Fans 选版结果合入当前曲库，并执行 LL/Fuji 对账与标签收尾
 * @param current 当前曲库快照
 * @param selected 本次选出的 LL 歌曲列表
 * @param previous 上次同步存档的 LL 歌曲列表
 * @returns 校验通过的新曲库与详细导入报告
 */
export function mergeLlFansLibrary(
  current: LibraryData,
  selected: LlSong[],
  previous: LlSong[] = [],
) {
  const draft = structuredClone(current);
  const prior = new Map(previous.map((song) => [String(song.song_id), song]));
  const incoming = new Set(selected.map((song) => song.song_id));
  // 统计上游消失的歌曲 ID（排除已知人工排除项），供运营核对但不自动删除
  const sourceRemovedIds = previous
    .filter(
      (song) =>
        !excludedLlSongs.has(String(song.song_id)) &&
        !incoming.has(song.song_id),
    )
    .map((song) => song.song_id);
  const manualOverrides: Overrides = [];
  const project = sourceTag(
    draft.tags,
    "metadata-project:love-live",
    "Love Live!",
    "企划",
    "track",
  );
  // 按来源 ID 升序逐首合并曲目与稳定版本，跳过排除列表中的歌曲
  let addedTracks = 0;
  let addedVersions = 0;
  for (const song of [...selected].sort(
    (a, b) => Number(a.song_id) - Number(b.song_id),
  )) {
    if (excludedLlSongs.has(String(song.song_id))) continue;
    const previousSong = prior.get(song.song_id);
    const { track, added } = updateTrack(
      draft,
      song,
      previousSong,
      project,
      manualOverrides,
    );
    if (added) addedTracks++;
    if (updateVersion(draft, track.id, song, previousSong, manualOverrides))
      addedVersions++;
  }
  // 重排 LL 曲目、执行广播体操清理与 BigBang 跨站合并，再刷新收录状态与孤立标签
  draft.tracks = sortLlTracks(draft.tracks);
  const { library, report: policy } = applyLlLibraryPolicy(draft);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  // 按最终落库态统计真实变更，避免联动曲规则回滚中间修改后产生误报
  const updates = finalImportUpdates(current, library);
  const report = {
    addedTracks,
    updatedTracks: updates.updatedTracks,
    addedVersions,
    updatedVersions: updates.updatedVersions,
    manualOverrides,
    sourceRemovedIds,
    policy,
    trackChanges: updates.trackChanges,
    versionChanges: updates.versionChanges,
  };
  return { library: validateLibrary(library), report };
}

/**
 * 在事务内加锁读取主曲库与上次 LL 快照，完成合并、对账持久化、曲库写回及资源检索入队
 * @param client 当前事务数据库连接
 * @param selected 本次选出的 LL 歌曲列表
 * @returns 导入统计、变更标记、检索入队结果及曲库 LL 总曲数
 */
export async function importLlFansLibrary(
  client: PoolClient,
  selected: LlSong[],
) {
  // 锁定主曲库并读出上次已存的 LL 元数据快照，用于人工改名保护比对
  const current = await lockLibrary(client);
  if (!current) throw Error("Missing production library");
  const { rows } = await client.query<{ source_data: { llfans?: LlSong } }>(
    "SELECT source_data FROM metadata_entities WHERE kind='track' AND project_id='love-live'",
  );
  const previous = rows.flatMap((row) =>
    row.source_data.llfans ? [row.source_data.llfans] : [],
  );
  // 执行内存合并并持久化对账绑定、写回主曲库、触发新曲资源检索
  const { library, report } = mergeLlFansLibrary(
    current.data,
    selected,
    previous,
  );
  const changed = JSON.stringify(library) !== JSON.stringify(current.data);
  await persistReconciliation(
    client,
    report.policy,
    bigBangSourceBindings(library),
  );
  if (changed) await replaceLockedLibrary(client, current, library);
  const resourceSearch = await queueImportedSongs(
    client,
    current.data,
    library,
  );
  return {
    ...report,
    changed,
    resourceSearch,
    totalLlSongs: library.tracks.filter((track) =>
      track.id.startsWith("llfans:track:"),
    ).length,
  };
}
