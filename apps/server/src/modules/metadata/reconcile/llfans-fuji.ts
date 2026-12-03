import { sourceTrack } from "@atlas/shared/rules/import-review";
import type {
  LibraryData,
  LibraryVersion,
  LibraryTag,
} from "@/modules/library/model.js";
import { llFansSingerKey } from "@/modules/metadata/sources/llfans/credits.js";
import {
  hasSourceId,
  mergeConfirmedTracks,
  mergeConfirmedVersions,
  mergeNotes,
  removeTracksWithoutVideos,
  retainSourceIds,
} from "./merge.js";
import type { LibraryPolicyReport } from "./merge.js";
import type { SourceBinding } from "./references.js";

// 收录排除约定（2026-10-12）：LL 249 保留人工排除，LL 625 为广播体操不收录到常规可唱曲库
const radioExerciseId = "625";
const radioExerciseTracks = new Set(["llfans:track:" + radioExerciseId]);
export const excludedLlSongs = new Map([
  ["249", "As Time Goes By：保留人工排除，不自动恢复"],
  [radioExerciseId, "广播体操：排除出常规可唱曲库"],
]);

// 已人工核实的跨企划联动曲对照：LL 594 <-> Fuji 5841（《異次元★♥BIGBANG》同一录音，两站署名口径不同）
// 官方七人演唱名单依据：https://www.ijigen-fes.jp/utagassen/theme.php
const bigBang = {
  llTrack: "llfans:track:594",
  fujiTrack: "fujiwarahaji:music:5841",
  llVersion: "llfans:selected:594",
  fujiVersion: "fujiwarahaji:associated:5841",
  performers: [
    "島村卯月",
    "最上静香",
    "月岡恋鐘",
    "高海千歌",
    "上原歩夢",
    "澁谷かのん",
    "日野下花帆",
  ],
  source: "https://www.lovelive-anime.jp/nijigasaki/detail.php?p=01_2579",
};

/**
 * 合并 LL 594 与 Fuji 5841 对应的《異次元★♥BIGBANG》曲目，同时保留双边来源 ID
 * @param input 当前曲库数据
 * @returns 合并后的曲库、保留的曲目 ID 及可选的曲目 ID 迁移对照；若曲库中两首均不存在则返回 undefined
 */
function mergeBigBangTracks(input: LibraryData) {
  const ll = sourceTrack(input, bigBang.llTrack);
  const fuji = sourceTrack(input, bigBang.fujiTrack);
  // 两边都存在时以 LL 记录为主 ID，否则保留先入库的那一条
  const keep = ll ?? fuji;
  if (!keep) return;
  const merged =
    fuji && fuji !== keep ? mergeConfirmedTracks(input, keep, fuji) : undefined;
  const library = merged?.library ?? input;
  // 在 additionalIds 中同时挂入双边来源 ID，确保后续同步可从任意一侧找回
  const tracks = library.tracks.map((track) =>
    track.id === keep.id
      ? {
          ...track,
          additionalIds: retainSourceIds(track, [
            bigBang.llTrack,
            bigBang.fujiTrack,
          ]),
        }
      : track,
  );
  return {
    library: { ...library, tracks },
    trackId: keep.id,
    remap: merged?.remap,
  };
}

/**
 * 为官方七人名单匹配或创建对应的演唱者标签
 * @param tags 当前曲库标签列表
 * @returns 更新后的标签列表与七人对应的标签 ID 数组
 */
function officialCredits(tags: LibraryTag[]) {
  const updatedTags = [...tags];
  const ids = bigBang.performers.map((name) => {
    const existing = updatedTags.find(
      (tag) =>
        !tag.mergedInto &&
        tag.scope === "songVersion" &&
        (tag.category === "performer" || tag.category === "歌手/乐队") &&
        tag.name === name,
    );
    if (existing) return existing.id;
    const id = "performer-llfans:" + llFansSingerKey(name);
    updatedTags.push({
      id,
      name,
      category: "performer",
      scope: "songVersion",
      aliases: [],
      status: "active",
    });
    return id;
  });
  return { tags: updatedTags, ids };
}

/**
 * 将《異次元★♥BIGBANG》版本的演唱者统一替换为官方七人名单，并保留其他非演唱者标签与备注
 * @param library 曲库数据
 * @param trackId 归并后的曲目 ID
 * @param keep 待更新的目标版本记录
 * @returns 更新后的曲库数据
 */
function creditBigBangVersion(
  library: LibraryData,
  trackId: string,
  keep: LibraryVersion,
): LibraryData {
  // 解析官方七人标签并筛出原有的非演唱者标签
  const { tags, ids } = officialCredits(library.tags);
  const nonPerformers = keep.tagIds.filter((id) => {
    const category = tags.find((tag) => tag.id === id)?.category;
    return (
      !id.startsWith("performer-") &&
      category !== "performer" &&
      category !== "歌手/乐队"
    );
  });
  // 写入双边版本来源 ID、七人署名与出处说明
  const attribution = "七人阵容依据：" + bigBang.source;
  const credited: LibraryVersion = {
    ...keep,
    additionalIds: retainSourceIds(keep, [
      bigBang.llVersion,
      bigBang.fujiVersion,
    ]),
    trackId,
    displayName: bigBang.performers.join("、"),
    tagIds: [...new Set([...nonPerformers, ...ids])],
    note: keep.note!.includes(attribution)
      ? keep.note
      : mergeNotes(keep.note, attribution),
  };
  return {
    ...library,
    tags,
    versions: library.versions.map((version) =>
      version.id === keep.id ? credited : version,
    ),
  };
}

/**
 * 合并《異次元★♥BIGBANG》在 LL 与 Fuji 两侧的演唱版本并统一七人署名
 * @param library 曲库数据
 * @param trackId 归并后的曲目 ID
 * @returns 更新后的曲库与可选的版本 ID 迁移对照
 */
function mergeBigBangVersions(library: LibraryData, trackId: string) {
  // 优先保留 LL 侧版本，其次 Fuji 侧版本；若均缺失则新建占位版本
  let keep =
    library.versions.find((version) =>
      hasSourceId(version, bigBang.llVersion),
    ) ?? library.versions.find((version) => version.id === bigBang.fujiVersion);
  if (!keep) {
    keep = {
      id: bigBang.llVersion,
      trackId,
      displayName: "",
      note: "",
      tagIds: [],
    };
    library = { ...library, versions: [...library.versions, keep] };
  }
  // 若另一侧 Fuji 版本同时存在，先合并版本并迁移视频挂载
  const other = library.versions.find(
    (version) => version !== keep && hasSourceId(version, bigBang.fujiVersion),
  );
  const merged = other
    ? mergeConfirmedVersions(library, keep, other)
    : undefined;
  return {
    library: creditBigBangVersion(
      merged?.library ?? library,
      trackId,
      merged?.kept ?? keep,
    ),
    remap: merged?.remap,
  };
}

/**
 * 应用 LL/Fuji 曲库收录与对账规则：清理无视频的广播体操（LL 625）并合并《異次元★♥BIGBANG》跨站记录
 * @param input 当前曲库数据
 * @returns 处理后的曲库数据与待同步到数据库的删除/迁移报告
 */
export function applyLlLibraryPolicy(input: LibraryData) {
  // 清理未挂载视频的广播体操曲目（若已挂视频则抛错阻断自动删除）
  const { library, removedTracks, removedVersions } = removeTracksWithoutVideos(
    input,
    radioExerciseTracks,
    "广播体操已有资源，需先核对资源去向；拒绝自动删除",
  );
  // 合并跨站联动曲目及其演唱版本，汇总 ID 迁移记录
  const track = mergeBigBangTracks(library);
  const version = track && mergeBigBangVersions(track.library, track.trackId);
  const report: LibraryPolicyReport = {
    removedTracks,
    removedVersions,
    mergedTracks: track?.remap ? [track.remap.from] : [],
    mergedVersions: version?.remap ? [version.remap.from] : [],
    itemRemaps: [track?.remap, version?.remap].filter(
      (link) => link !== undefined,
    ),
  };
  return { library: version?.library ?? library, report };
}

/**
 * 生成 Fuji 侧《異次元★♥BIGBANG》来源 ID 到归并后曲库实体 ID 的绑定列表
 * @param library 归并后的曲库数据
 * @returns 需要回写到 metadata_entities 的来源绑定列表
 */
export function bigBangSourceBindings(library: LibraryData): SourceBinding[] {
  const track = sourceTrack(library, bigBang.fujiTrack);
  const version = library.versions.find((item) =>
    hasSourceId(item, bigBang.fujiVersion),
  );
  const bindings: SourceBinding[] = [];
  if (track)
    bindings.push({ sourceId: bigBang.fujiTrack, libraryId: track.id });
  if (version)
    bindings.push({ sourceId: bigBang.fujiVersion, libraryId: version.id });
  return bindings;
}
