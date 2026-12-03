import {
  inferVideoTags,
  inferSiblingVocalTags,
} from "@atlas/shared/rules/tag-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import type { LibraryData, LibraryVideo } from "@/modules/library/model.js";

/**
 * 构建按视频标题、分 P 标题与曲目别名推断人声标签的辅助函数
 * @param library 曲库数据快照
 * @returns 接收单个视频并返回关联曲目、分 P 标题及规则推断标签的函数
 */
function titleEvidence(library: LibraryData) {
  const tracks = new Map(library.tracks.map((track) => [track.id, track]));
  const versions = new Map(
    library.versions.map((version) => [version.id, version]),
  );
  return (video: LibraryVideo) => {
    const version = versions.get(video.songVersionId);
    const track = version && tracks.get(version.trackId);
    // 早期入库资源把视频标题与分 P 标题拼在同一字段中，缺少拆分字段时按最后一个 " / " 拆开
    const split = video.title.lastIndexOf(" / ");
    const title =
      video.sourceTitle ??
      (split < 0 ? video.title : video.title.slice(0, split));
    const part =
      video.sourcePartTitle ?? (split < 0 ? "" : video.title.slice(split + 3));
    const names = track ? [track.title, ...(track.aliases || [])] : [];
    return {
      track,
      part,
      inferred: inferVideoTags(title, part, video.url, names),
    };
  };
}

/**
 * 依据标题规则批量重标曲库人声标签，并与外部参考映射比对标记冲突条目
 * @param library 原始曲库数据（不会被原地修改）
 * @param reference 按资源标识索引的参考人声标签映射（`"on"` / `"off"`）
 * @returns 更新后的曲库副本、标签变更列表及与参考数据冲突的条目列表
 */
export function relabelVocals(
  library: LibraryData,
  reference: Record<string, string>,
) {
  const data = structuredClone(library);
  const changes = [];
  const conflicts = [];
  const evidenceFor = titleEvidence(data);
  const marker = "custom-vocal-conflict-temp";
  for (const video of data.videos) {
    const { track, part, inferred } = evidenceFor(video);
    const before = video.tagIds.filter((t) => t === "on" || t === "off");
    video.tagIds = video.tagIds.filter((t) => t !== marker);
    // 仅当标题规则给出唯一明确判定时覆盖 on/off 标签
    if (inferred.length === 1) {
      video.tagIds = video.tagIds.filter((t) => t !== "on" && t !== "off");
      video.tagIds.push(inferred[0]);
      if (JSON.stringify(before) !== JSON.stringify(inferred))
        changes.push({
          id: video.id,
          title: video.title,
          url: video.url,
          before,
          after: inferred,
        });
    }
    // 当前标签与参考备份不一致时打上临时冲突标记，方便人工排查
    const current = video.tagIds.filter((t) => t === "on" || t === "off");
    const backup = reference[resourceIdentity(video.url)];
    if (
      backup &&
      current.length &&
      !(current.length === 1 && current[0] === backup)
    ) {
      video.tagIds.push(marker);
      conflicts.push({
        id: video.id,
        song: track?.title || "",
        title: video.title,
        part,
        url: video.url,
        current,
        backup,
      });
    }
  }
  for (const id of ["on", "off"])
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name: id === "on" ? "On Vocal" : "Off Vocal",
        scope: "video",
      });
  data.tags = data.tags.filter((t) => t.id !== marker);
  if (conflicts.length)
    data.tags.push({
      id: marker,
      name: "人声标签冲突（临时）",
      scope: "video",
    });
  return { data, changes, conflicts };
}

/**
 * 清空全部历史人声标签，重新按标题规则和同视频兄弟分 P 关系推断并补标未标注标记
 * @param library 原始曲库数据（不会被原地修改）
 * @returns 重置人声标签后的曲库副本
 */
export function resetVocalTags(library: LibraryData) {
  const data = structuredClone(library);
  const evidenceFor = titleEvidence(data);
  const removed = new Set([
    "on",
    "off",
    "vocal-unmarked",
    "custom-vocal-conflict-temp",
  ]);
  for (const video of data.videos) {
    const { inferred } = evidenceFor(video);
    video.tagIds = [
      ...video.tagIds.filter((id) => !removed.has(id)),
      ...inferred,
    ];
  }
  // 结合同一 BV 下已判定的兄弟分 P 补全剩余分 P 的人声标签
  inferSiblingVocalTags(data.videos);
  for (const video of data.videos)
    if (!video.tagIds.some((id) => id === "on" || id === "off"))
      video.tagIds.push("vocal-unmarked");
  data.tags = data.tags.filter((t) => t.id !== "custom-vocal-conflict-temp");
  for (const [id, name] of [
    ["on", "On Vocal"],
    ["off", "Off Vocal"],
    ["vocal-unmarked", "未标注Vocal"],
  ])
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({ id, name, scope: "video" });
  return data;
}
