import type { PoolClient } from "pg";
import {
  append as appendImportedTrack,
  sourceTrack,
} from "@atlas/shared/rules/import-review";
import {
  lockLibrary,
  replaceLockedLibrary,
} from "@/modules/library/repository.js";
import {
  validateLibrary,
  type LibraryData,
  type LibraryTag,
} from "@/modules/library/model.js";
import {
  enforceRecordingStatus,
  cleanupUnusedLibraryTags,
} from "@/modules/library/tags.js";
import { queueImportedSongs } from "@/modules/resources/search/queue-imported.js";
import { finalImportUpdates } from "@/modules/metadata/storage/import-stats.js";
import { key } from "@/modules/metadata/identity.js";
import {
  applyLlLibraryPolicy,
  bigBangSourceBindings,
} from "@/modules/metadata/reconcile/llfans-fuji.js";
import { persistReconciliation } from "@/modules/metadata/reconcile/references.js";
import {
  hasSourceId,
  removeTracksWithoutVideos,
} from "@/modules/metadata/reconcile/merge.js";
import { labels, excludedFujiSongIds } from "./directory.js";
import type { FujiSong } from "./types.js";

type ManualEdits = { songId: string; field: string }[];

/**
 * 按 ID 或同名同分类复用/创建曲库标签，并同步最新名称与作用域
 * @param tags 曲库标签列表
 * @param id 预期标签 ID
 * @param name 标签名称
 * @param category 标签分类
 * @param scope 标签作用域
 * @returns 实际使用的标签 ID
 */
function sourceTag(
  tags: LibraryTag[],
  id: string,
  name: string,
  category: string,
  scope: LibraryTag["scope"],
) {
  const existing =
    tags.find((t) => t.id === id) ??
    tags.find(
      (t) => t.name === name && t.category === category && t.scope === scope,
    );
  if (existing) {
    Object.assign(existing, { name, category, scope });
    return existing.id;
  }
  tags.push({ id, name, category, scope, aliases: [], status: "active" });
  return id;
}

/**
 * 生成符合 CC BY-NC 4.0 许可要求的 Fuji 出处说明文本
 * @param song Fuji 歌曲记录
 * @returns 多行出处备注
 */
function attribution(song: FujiSong) {
  return `来源：アイマス楽曲DB ふじわらはじめ ${song.sourceUrl}\nCC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/\n歌曲关联成员／组合名义，经结构化整理，不代表一个录音版本的完整阵容。`;
}

/**
 * 新增或增量更新单首 Fuji 曲目及其系列标签，保留人工修改过的标题
 * @param library 曲库草稿
 * @param song 本次采集的 Fuji 歌曲
 * @param previous 上次同步快照
 * @param project 偶像大师企划标签 ID
 * @param edits 人工编辑冲突收集列表
 * @returns 曲目记录及是否为新增标记
 */
function updateTrack(
  library: LibraryData,
  song: FujiSong,
  previous: FujiSong | undefined,
  project: string,
  edits: ManualEdits,
) {
  const seriesName = labels[song.musicType];
  if (!seriesName)
    throw Error("Unsupported Idolmaster music_type: " + song.musicType);
  const series = sourceTag(
    library.tags,
    "fujiwarahaji:series:" + song.musicType,
    seriesName,
    "系列与组合",
    "track",
  );
  const id = "fujiwarahaji:music:" + song.songId;
  const track = sourceTrack(library, id);
  if (!track)
    return {
      track: appendImportedTrack(library, {
        id,
        title: song.title,
        aliases: [],
        note: attribution(song),
        tagIds: [project, series],
      }),
      added: true,
    };
  // 对比上次导入标题，仅在未被人工改名时覆盖，否则保留人工标题并登记冲突
  if (previous && track.title === previous.title) track.title = song.title;
  else if (track.title !== song.title)
    edits.push({ songId: song.songId, field: "title" });
  const manualTags = track.tagIds.filter(
    (tag) =>
      !tag.startsWith("fujiwarahaji:series:") &&
      !tag.startsWith("fujiwarahaji:unit:"),
  );
  track.tagIds = [...new Set([...manualTags, project, series])];
  return { track, added: false };
}

function singers(song: FujiSong) {
  return song.credits.map((credit) => credit.name).join("、");
}

/**
 * 新增或增量更新歌曲对应的稳定关联版本（fujiwarahaji:associated:<songId>）及演唱者标签
 * @param library 曲库草稿
 * @param song 本次采集的 Fuji 歌曲
 * @param previous 上次同步快照
 * @param trackId 所属曲目 ID
 * @param edits 人工编辑冲突收集列表
 * @returns 是否新增了版本记录
 */
function updateVersion(
  library: LibraryData,
  song: FujiSong,
  previous: FujiSong | undefined,
  trackId: string,
  edits: ManualEdits,
) {
  const id = "fujiwarahaji:associated:" + song.songId;
  const displayName = singers(song);
  const tags = song.credits.map((p) =>
    sourceTag(
      library.tags,
      "performer-fuji:" + key(p.type, p.tax_id ?? p.name),
      p.name,
      "performer",
      "songVersion",
    ),
  );
  const version = library.versions.find((v) => hasSourceId(v, id));
  if (!version) {
    library.versions.push({
      id,
      trackId,
      displayName,
      note:
        song.kind +
        "\n" +
        attribution(song) +
        "\n依据：" +
        song.sourceUrls.join("；"),
      tagIds: tags,
    });
    return true;
  }
  // 仅当版本署名未被人工修改时同步更新演唱者展示名与标签
  if (previous && version.displayName === singers(previous)) {
    version.displayName = displayName;
    const manual = version.tagIds.filter(
      (tag) => library.tags.find((t) => t.id === tag)?.category !== "performer",
    );
    version.tagIds = [...new Set([...manual, ...tags])];
  } else if (version.displayName !== displayName)
    edits.push({ songId: song.songId, field: "singers" });
  return false;
}

/**
 * 清理曲库中属于 excludedFujiSongIds 且未挂载视频的曲目，并从 additionalIds 中摘除排除 ID
 * @param library 曲库草稿（原地更新）
 * @returns 被移除的曲目与版本 ID 列表
 */
export function applyFujiLibraryPolicy(library: LibraryData) {
  const excluded = new Set(
    [...excludedFujiSongIds].map((id) => "fujiwarahaji:music:" + id),
  );
  const result = removeTracksWithoutVideos(
    library,
    excluded,
    "Excluded Fuji song acquired resources; review before deletion",
  );
  library.tracks = result.library.tracks;
  library.versions = result.library.versions;
  for (const track of library.tracks)
    if (track.additionalIds)
      track.additionalIds = track.additionalIds.filter(
        (id) => !excluded.has(id),
      );
  return {
    removedTracks: result.removedTracks,
    removedVersions: result.removedVersions,
  };
}

/**
 * 在内存中将 Fuji 选曲合入当前曲库，并依次应用 LL/Fuji 跨站对账、Fuji 排除策略与标签整理
 * @param current 当前曲库快照
 * @param songs 本轮选中的 Fuji 歌曲列表
 * @param previous 上次入库保存的 Fuji 歌曲列表
 * @returns 校验通过的新曲库与详细统计报告
 */
export function mergeFujiLibrary(
  current: LibraryData,
  songs: FujiSong[],
  previous: FujiSong[] = [],
) {
  const draft = structuredClone(current);
  const prior = new Map(previous.map((song) => [String(song.songId), song]));
  const incoming = new Set(songs.map((song) => song.songId));
  // 统计上游移除的歌曲（排除已知人工排除项）供核查
  const sourceRemovedIds = previous
    .filter(
      (s) =>
        !excludedFujiSongIds.has(String(s.songId)) && !incoming.has(s.songId),
    )
    .map((s) => s.songId);
  const manualOverrides: ManualEdits = [];
  for (const tag of draft.tags)
    if (tag.id.startsWith("llfans:series:")) tag.category = "系列与组合";
  const project = sourceTag(
    draft.tags,
    "metadata-project:idolmaster",
    "アイドルマスター",
    "企划",
    "track",
  );
  // 逐首合入未排除的 Fuji 曲目与关联版本
  let addedTracks = 0;
  let addedVersions = 0;
  for (const song of songs) {
    if (excludedFujiSongIds.has(String(song.songId))) continue;
    const previousSong = prior.get(song.songId);
    const { track, added } = updateTrack(
      draft,
      song,
      previousSong,
      project,
      manualOverrides,
    );
    if (added) addedTracks++;
    if (updateVersion(draft, song, previousSong, track.id, manualOverrides))
      addedVersions++;
  }
  // 执行跨站联动曲合并、Fuji 排除清理、收录状态重算及无用标签回收
  const { library, report: policy } = applyLlLibraryPolicy(draft);
  const fujiPolicy = applyFujiLibraryPolicy(library);
  enforceRecordingStatus(library);
  cleanupUnusedLibraryTags(library);
  const changes = finalImportUpdates(current, library);
  return {
    library: validateLibrary(library),
    report: {
      addedTracks,
      addedVersions,
      updatedTracks: changes.updatedTracks,
      updatedVersions: changes.updatedVersions,
      manualOverrides,
      sourceRemovedIds,
      policy,
      fujiPolicy,
      trackChanges: changes.trackChanges,
      versionChanges: changes.versionChanges,
    },
  };
}

/**
 * 在事务内加锁合并 Fuji 歌曲到主曲库、持久化跨站对账绑定并将新增曲目加入资源检索队列
 * @param client 当前事务数据库连接
 * @param songs 本轮选中的 Fuji 歌曲列表
 * @returns 导入统计、变更标记、检索入队结果及曲库 Fuji 总曲数
 */
export async function importFujiLibrary(client: PoolClient, songs: FujiSong[]) {
  // 锁定主曲库并读取上次导入的 Fuji 元数据快照
  const current = await lockLibrary(client);
  if (!current) throw Error("Missing production library");
  const prior = await client.query<{ source_data: { fuji?: FujiSong } }>(
    "SELECT source_data FROM metadata_entities WHERE project_id='idolmaster' AND kind='track'",
  );
  const previous = prior.rows
    .map((row) => row.source_data.fuji)
    .filter((song): song is FujiSong => Boolean(song));
  // 执行合并、持久化 BigBang 等对账绑定、写回主曲库并触发资源检索
  const { library, report } = mergeFujiLibrary(current.data, songs, previous);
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
    totalFujiSongs: library.tracks.filter((t) =>
      t.id.startsWith("fujiwarahaji:music:"),
    ).length,
  };
}
