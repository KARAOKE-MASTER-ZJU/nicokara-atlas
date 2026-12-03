import type {
  LibraryData,
  LibraryTrack,
  LibraryVersion,
} from "@/modules/library/model.js";

// 实体合并后的旧 ID 到新 ID 映射项
export interface ItemRemap {
  from: string;
  to: string;
}

// 曲库对账策略执行报告（汇总删除、合并及 ID 迁移记录）
export interface LibraryPolicyReport {
  removedTracks: string[];
  removedVersions: string[];
  mergedTracks: string[];
  mergedVersions: string[];
  itemRemaps: ItemRemap[];
}

type Identified = { id: string; additionalIds?: string[] };

/**
 * 判断记录的主 ID 或 additionalIds 是否包含指定来源 ID
 * @param record 含主 ID 与附加 ID 的曲目或版本记录
 * @param id 待检查的来源 ID
 * @returns 是否匹配
 */
export function hasSourceId(record: Identified, id: string): boolean {
  return record.id === id || record.additionalIds?.includes(id) === true;
}

/**
 * 将新的来源 ID 合并进记录的 additionalIds，自动去重并排除主 ID 本身
 * @param record 目标记录
 * @param ids 需要保留的来源 ID 列表
 * @returns 去重后的附加 ID 列表
 */
export function retainSourceIds(record: Identified, ids: string[]): string[] {
  return [...new Set([...(record.additionalIds ?? []), ...ids])].filter(
    (id) => id !== record.id,
  );
}

/**
 * 合并两段备注文本，跳过空值并按段落去重拼接
 * @param first 第一段备注
 * @param second 第二段备注
 * @returns 合并后的备注字符串
 */
export function mergeNotes(first?: string, second?: string): string {
  return [...new Set([first, second].filter(Boolean))].join("\n\n");
}

/**
 * 删除指定 ID 的曲目及其下属演唱版本；若任一版本仍关联视频则中止删除并抛错
 * @param library 曲库数据
 * @param ids 待删除的曲目 ID 集合
 * @param refusal 存在挂载视频时抛出的拒删提示
 * @returns 更新后的曲库以及被删除的曲目与版本 ID 列表
 */
export function removeTracksWithoutVideos(
  library: LibraryData,
  ids: ReadonlySet<string>,
  refusal: string,
) {
  const removedTracks = library.tracks
    .filter((track) => ids.has(track.id))
    .map((track) => track.id);
  const removedIds = new Set(removedTracks);
  const removedVersions = library.versions
    .filter((version) => removedIds.has(version.trackId))
    .map((version) => version.id);
  if (!removedTracks.length) return { library, removedTracks, removedVersions };
  // 若待删版本下仍挂有视频资源，拒绝自动删除以免丢数据
  const versionIds = new Set(removedVersions);
  if (library.videos.some((video) => versionIds.has(video.songVersionId)))
    throw new Error(refusal);
  return {
    library: {
      ...library,
      tracks: library.tracks.filter((track) => !ids.has(track.id)),
      versions: library.versions.filter(
        (version) => !versionIds.has(version.id),
      ),
    },
    removedTracks,
    removedVersions,
  };
}

/**
 * 将已确认同一作品的 absorb 曲目并入 keep 曲目，并迁移其下所有版本
 * @param library 曲库数据
 * @param keep 保留的主曲目记录
 * @param absorb 被吸收的重复曲目记录
 * @returns 合并后的曲库、保留曲目快照及数据库迁移用的 ID 对照
 */
export function mergeConfirmedTracks(
  library: LibraryData,
  keep: LibraryTrack,
  absorb: LibraryTrack,
) {
  // 聚合附加 ID、别名、标签、备注，并在 mergedTrackRecords 中保留被吸收记录的完整副本
  const merged: LibraryTrack = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      absorb.id,
      ...(absorb.additionalIds ?? []),
    ]),
    aliases: [
      ...new Set([...keep.aliases, ...absorb.aliases, absorb.title]),
    ].filter((name) => name !== keep.title),
    tagIds: [...new Set([...keep.tagIds, ...absorb.tagIds])],
    note: mergeNotes(keep.note, absorb.note),
    mergedTrackRecords: [
      ...(keep.mergedTrackRecords ?? []),
      structuredClone(absorb),
    ],
  };
  // 移除 absorb 曲目，将其下属版本的 trackId 全部指向 keep.id
  const result = {
    ...library,
    tracks: library.tracks
      .filter((track) => track.id !== absorb.id)
      .map((track) => (track.id === keep.id ? merged : track)),
    versions: library.versions.map((version) =>
      version.trackId === absorb.id
        ? { ...version, trackId: keep.id }
        : version,
    ),
  };
  return {
    library: result,
    kept: merged,
    remap: { from: absorb.id, to: keep.id },
  };
}

/**
 * 将同一录音的 absorb 版本并入 keep 版本，并把关联视频改挂到保留版本
 * @param library 曲库数据
 * @param keep 保留的主版本记录
 * @param absorb 被吸收的重复版本记录
 * @returns 合并后的曲库、保留版本快照及数据库迁移用的 ID 对照
 */
export function mergeConfirmedVersions(
  library: LibraryData,
  keep: LibraryVersion,
  absorb: LibraryVersion,
) {
  // 聚合附加 ID、标签与备注，并留存被吸收版本的完整快照
  const merged: LibraryVersion = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      absorb.id,
      ...(absorb.additionalIds ?? []),
    ]),
    tagIds: [...new Set([...keep.tagIds, ...absorb.tagIds])],
    note: mergeNotes(keep.note, absorb.note),
    mergedVersionRecords: [
      ...(keep.mergedVersionRecords ?? []),
      structuredClone(absorb),
    ],
  };
  // 移除 absorb 版本，并将其下属视频的 songVersionId 迁移至 keep.id
  const result = {
    ...library,
    versions: library.versions
      .filter((version) => version.id !== absorb.id)
      .map((version) => (version.id === keep.id ? merged : version)),
    videos: library.videos.map((video) =>
      video.songVersionId === absorb.id
        ? { ...video, songVersionId: keep.id }
        : video,
    ),
  };
  return {
    library: result,
    kept: merged,
    remap: { from: absorb.id, to: keep.id },
  };
}
