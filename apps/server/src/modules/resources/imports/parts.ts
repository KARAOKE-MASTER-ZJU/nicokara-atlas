import type {
  LibraryData,
  LibraryVersion,
  LibraryVideo,
} from "@/modules/library/model.js";
import { randomUUID } from "node:crypto";
import type { BilibiliPart, BilibiliVideo } from "@atlas/bilibili";
import {
  tagNewResources,
  videoSourceTags,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";

/**
 * 将秒数或时长字符串格式化为分:秒（或时:分:秒）文本
 * @param value 原始时长值（秒数或已格式化字符串）
 * @returns 格式化后的时长文本
 */
function duration(value: unknown) {
  if (typeof value === "string" && value.includes(":")) return value;
  const n = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const seconds = String(n % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/**
 * 获取曲库中的「未归类」曲目，若不存在则自动创建并加入曲库
 * @param data 待修改的曲库数据
 * @returns 「未归类」曲目对象
 */
export function unclassifiedTrack(data: LibraryData) {
  let track =
    data.tracks.find((t) => t.id === "unclassified-resources") ||
    data.tracks.find((t) => t.title === "未归类");
  if (!track) {
    track = {
      id: "unclassified-resources",
      title: "未归类",
      aliases: [],
      tagIds: [],
      note: "",
    };
    data.tracks.push(track);
  }
  return track;
}

/**
 * 将单个视频分 P 追加到目标歌曲与演唱版本下，自动去重并打上相应人声与审核标签
 * @param data 待修改的曲库数据
 * @param item 所属 B 站视频信息
 * @param part 目标分 P 信息
 * @param trackId 目标歌曲 ID
 * @param versionId 可选的目标演唱版本 ID
 * @param options 可选配置，`manual` 为 true 时表示手动导入（不加待审核标签）
 * @returns 实际新增的资源数（0 表示已存在跳过，1 表示新增成功）
 */
export function appendImportPart(
  data: LibraryData,
  item: BilibiliVideo,
  part: BilibiliPart,
  trackId: string,
  versionId?: string | null,
  { manual = false } = {},
) {
  const track = data.tracks.find((track) => track.id === trackId);
  if (!track)
    throw Object.assign(Error("目标歌曲已删除，请重新核对"), { status: 409 });
  const versions = data.versions.filter(
    (version) => version.trackId === trackId,
  );
  const versionIds = new Set(versions.map((version) => version.id));
  const url = `https://www.bilibili.com/video/${item.bvid}/?p=${Number(part.page) || 1}`;
  const identity = resourceIdentity(url);
  // 若目标歌曲下任意演唱版本已收录同标识分 P，则直接去重跳过
  if (
    data.videos.some(
      (video) =>
        versionIds.has(video.songVersionId) &&
        resourceIdentity(video.url) === identity,
    )
  )
    return 0;
  const version = ensureImportVersion(data, versions, trackId, versionId);
  const video = importedVideo(item, part, version.id, url);
  const titles = [track.title, ...(track.aliases || [])];
  // 手动导入仅按标题推断人声标签；来源导入/人工核对额外执行异常时长判定并标记「待审核」
  if (manual) {
    video.tagIds = inferVideoTags(item.title, part.part || "", url, titles);
    if (!video.tagIds.length) video.tagIds.push("vocal-unmarked");
  } else {
    tagNewResources([video], data.videos, titles);
    video.tagIds.push("pending-review");
  }
  ensureResourceTags(data, video.tagIds);
  data.videos.push(video);
  return 1;
}

/**
 * 解析分 P 应挂载的演唱版本；未指定且存在多版本时复用或创建「待确认演唱者」占位版本
 * @param data 待修改的曲库数据
 * @param versions 目标歌曲现有的演唱版本列表
 * @param trackId 目标歌曲 ID
 * @param versionId 可选的指定演唱版本 ID
 * @returns 最终挂载的目标演唱版本对象
 */
function ensureImportVersion(
  data: LibraryData,
  versions: LibraryVersion[],
  trackId: string,
  versionId?: string | null,
) {
  let version: LibraryVersion | undefined;
  if (versionId) {
    version = versions.find((candidate) => candidate.id === versionId);
    if (!version)
      throw Object.assign(Error("原唱已变化，请重新核对"), { status: 409 });
  } else {
    version =
      versions.length === 1
        ? versions[0]
        : versions.find(
            (candidate) => candidate.displayName === "待确认演唱者",
          );
  }
  if (version) return version;
  const placeholder = {
    id: "version-background-" + randomUUID(),
    trackId,
    displayName: "待确认演唱者",
    tagIds: [],
    note: "",
  };
  data.versions.push(placeholder);
  return placeholder;
}

// 系统内置视频标签 ID 到展示名称的映射表
const resourceTagNames: Record<string, string> = {
  on: "On Vocal",
  off: "Off Vocal",
  "vocal-unmarked": "未标注Vocal",
  "pending-review": "待审核",
  "custom-time-anomaly": "时间异常",
};

/**
 * 确保曲库标签定义表中包含指定的全部视频标签 ID
 * @param data 待修改的曲库数据
 * @param ids 本次使用到的标签 ID 列表
 */
export function ensureResourceTags(data: LibraryData, ids: string[]) {
  for (const id of ids)
    if (!data.tags.some((tag) => tag.id === id))
      data.tags.push({ id, name: resourceTagNames[id] || id, scope: "video" });
}

/**
 * 根据 B 站视频与分 P 元数据构造新的曲库视频记录
 * @param item 所属 B 站视频元数据
 * @param part 目标分 P 元数据
 * @param versionId 挂载的演唱版本 ID
 * @param url 规范化后的分 P 链接
 * @returns 新建的曲库视频对象
 */
function importedVideo(
  item: BilibiliVideo,
  part: BilibiliPart,
  versionId: string,
  url: string,
): LibraryVideo {
  return {
    id: "video-background-" + randomUUID(),
    songVersionId: versionId,
    title:
      item.title +
      ((item.parts?.length ?? 0) > 1
        ? ` / ${part.part || "P" + part.page}`
        : ""),
    sourceTitle: item.title,
    sourcePartTitle: part.part || "",
    sourceTags: videoSourceTags(item),
    url,
    platform: "Bilibili",
    duration: duration(part.duration),
    uploader: item.author || "",
    uploaderId: /^[1-9]\d*$/.test(String(item.uploaderId || ""))
      ? String(item.uploaderId)
      : null,
    priority: Number(item.videoWeight) || 0,
    weightMetadata: item.weightMetadata,
    available: true,
    reviewEligible: true,
    tagIds: [],
    note: "",
  };
}
