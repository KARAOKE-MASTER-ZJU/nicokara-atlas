import { uploaderTagId, videoUrl } from "@atlas/shared/rules/catalog";
import type {
  CatalogDocument,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import type { CatalogSnapshot, Resource, Song, Tag } from "./model.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const list = (
  value: unknown,
  check: (item: Record<string, unknown>) => boolean,
) => Array.isArray(value) && value.every((item) => object(item) && check(item));
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const tagged = (item: Record<string, unknown>) =>
  typeof item.id === "string" && strings(item.tagIds);

/**
 * 校验接口返回的曲库并补上视频链接
 * @param value GET /api/library 的响应
 */
export function parseCatalog(value: unknown): CatalogSnapshot {
  if (!object(value) || typeof value.version !== "string")
    throw new Error("未读取到曲库数据");
  const { songs, videos, tags } = value as unknown as CatalogDocument;
  if (
    !list(
      tags,
      (tag) => typeof tag.id === "string" && typeof tag.name === "string",
    ) ||
    !list(songs, (song) => tagged(song) && typeof song.title === "string") ||
    !list(
      videos,
      (video) =>
        tagged(video) &&
        typeof video.bvid === "string" &&
        typeof video.page === "number",
    )
  )
    throw new Error("曲库数据格式不正确");
  return {
    version: value.version,
    tags,
    songs,
    videos: videos.map(withUrl),
  };
}

export const withUrl = (video: CatalogVideo): Resource => ({
  ...video,
  // 本地示例曲库与旧数据没有 B 站标签
  sourceTags: video.sourceTags ?? [],
  url: videoUrl(video.bvid, video.page),
});

// 只用于展示和筛选的标签，不写回服务器
export const unrecordedTag: Tag = {
  id: "unrecorded",
  name: "未收录",
  scope: "song",
  kind: "attribute",
  group: "收录状态",
  order: null,
  aliases: [],
  uploaderMid: null,
  updatedAt: "",
};

const reviewTag = (id: string, name: string, order: number): Tag => ({
  id,
  name,
  scope: "video",
  kind: "attribute",
  group: "审核状态",
  order,
  aliases: [],
  uploaderMid: null,
  updatedAt: "",
});
// 资源的审核状态，用来筛选「只看已审核」或找出待审核的资源
export const reviewTags = {
  reviewed: reviewTag("review-reviewed", "已审核", 0),
  unreviewed: reviewTag("review-unreviewed", "未审核", 1),
  pending: reviewTag("review-pending", "待入库", 2),
  rejected: reviewTag("review-rejected", "已排除", 3),
};
export const isDerivedTag = (id: string) =>
  id === "unrecorded" || id.startsWith("review-");

/**
 * 补上展示用的派生标签，不修改原快照：
 * - 没有可用资源的歌曲带「未收录」，方便打轴的人找还没做的歌
 * - 每条资源带审核状态标签
 * - 有 UP 主编号但还没有 UP 主标签的资源，补一个以编号命名的 UP 主标签
 * - 没挂到歌曲的资源各自生成一张卡片
 */
export function catalogForReading(snapshot: CatalogSnapshot): CatalogSnapshot {
  const tags = new Map(snapshot.tags.map((tag) => [tag.id, tag]));
  tags.set(unrecordedTag.id, unrecordedTag);
  for (const tag of Object.values(reviewTags)) tags.set(tag.id, tag);
  const byMid = new Map(
    snapshot.tags.flatMap((tag) =>
      tag.uploaderMid ? [[tag.uploaderMid, tag.id] as const] : [],
    ),
  );
  const recorded = new Set<string>();
  const videos = snapshot.videos.map((source) => {
    if (source.songId && source.available) recorded.add(source.songId);
    const video = {
      ...source,
      tagIds: [...source.tagIds, reviewTags[source.status].id],
    };
    if (!video.uploaderMid) return video;
    let id = byMid.get(video.uploaderMid);
    if (!id) {
      id = uploaderTagId(video.uploaderMid);
      byMid.set(video.uploaderMid, id);
      tags.set(id, {
        id,
        name: video.uploaderName || "UID " + video.uploaderMid,
        scope: "video",
        kind: "uploader",
        group: null,
        order: null,
        aliases: [],
        uploaderMid: video.uploaderMid,
        updatedAt: "",
      });
    }
    return video.tagIds.includes(id)
      ? video
      : { ...video, tagIds: [...video.tagIds, id] };
  });
  const songs: Song[] = snapshot.songs.map((song) =>
    recorded.has(song.id)
      ? song
      : { ...song, tagIds: [...song.tagIds, "unrecorded"] },
  );
  for (const video of videos)
    if (!video.songId)
      songs.push({
        id: video.id,
        title: video.title,
        artist: "",
        aliases: video.partTitle ? [video.partTitle] : [],
        groupId: null,
        note: "",
        status: video.status === "rejected" ? "excluded" : "active",
        tagIds: [],
        updatedAt: video.updatedAt,
        unattached: true,
      });
  return { version: snapshot.version, tags: [...tags.values()], songs, videos };
}
