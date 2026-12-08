import { uploaderTagId, videoUrl } from "@atlas/shared/rules/catalog";
import type {
  CatalogCategory,
  CatalogDocument,
  CatalogUploader,
  CatalogVideo,
  Vocal,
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
const named = (item: Record<string, unknown>) =>
  typeof item.id === "string" && typeof item.name === "string";

/**
 * 服务器的分类 → 网页侧栏用的标签（过渡做法，6b 换成分类树）
 * @param category 曲库里的一个分类
 */
export const categoryTag = (category: CatalogCategory): Tag => ({
  id: category.id,
  name: category.name,
  scope: "song",
  kind: "series",
  group: null,
  order: category.order ?? null,
  aliases: category.aliases ?? [],
  parentId: category.parentId ?? null,
  updatedAt: category.updatedAt ?? "",
});

/**
 * 校验接口返回的曲库并补上视频链接；分类转成网页用的标签，歌曲的 categoryIds 转成 tagIds
 * @param value GET /api/library 的响应
 */
export function parseCatalog(value: unknown): CatalogSnapshot {
  if (!object(value) || typeof value.version !== "string")
    throw new Error("未读取到曲库数据");
  const { songs, videos, categories } = value as unknown as CatalogDocument;
  // 本地示例曲库可能没有 UP 主表；格式不对的条目丢掉，不影响曲库读取
  const uploaders = Array.isArray(value.uploaders)
    ? (value.uploaders as unknown[]).filter(
        (item): item is CatalogUploader =>
          object(item) &&
          typeof item.mid === "number" &&
          typeof item.name === "string",
      )
    : [];
  if (
    !list(categories, named) ||
    !list(
      songs,
      (song) =>
        typeof song.id === "string" &&
        strings(song.categoryIds) &&
        typeof song.title === "string",
    ) ||
    !list(
      videos,
      (video) =>
        typeof video.id === "string" &&
        typeof video.bvid === "string" &&
        typeof video.page === "number",
    )
  )
    throw new Error("曲库数据格式不正确");
  return {
    version: value.version,
    tags: categories.map(categoryTag),
    songs: songs.map(({ categoryIds, ...song }) => ({
      ...song,
      // 本地示例曲库可能没有关键词
      keywords: song.keywords ?? [],
      tagIds: categoryIds,
    })),
    videos: videos.map(withUrl),
    uploaders,
  };
}

export const withUrl = (video: CatalogVideo): Resource => ({
  ...video,
  // 本地示例曲库没有 B 站标签
  sourceTags: video.sourceTags ?? [],
  keywords: video.keywords ?? [],
  url: videoUrl(video.bvid, video.page),
  tagIds: [],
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
  updatedAt: "",
});
// 资源的审核状态，用来筛选「只看已审核」或找出待审核的资源
export const reviewTags = {
  reviewed: reviewTag("review-reviewed", "已审核", 0),
  unreviewed: reviewTag("review-unreviewed", "未审核", 1),
  pending: reviewTag("review-pending", "待入库", 2),
  rejected: reviewTag("review-rejected", "已排除", 3),
};
const vocalTag = (id: string, name: string, order: number): Tag => ({
  id,
  name,
  scope: "video",
  kind: "attribute",
  group: "人声",
  order,
  aliases: [],
  updatedAt: "",
});
// 资源的人声（vocal 字段）在侧栏和卡片上仍按标签显示与筛选；改人声要改字段，不是挂标签
export const vocalTags = {
  on: vocalTag("on", "On Vocal", 0),
  off: vocalTag("off", "Off Vocal", 1),
  unknown: vocalTag("vocal-unmarked", "未标注Vocal", 2),
} satisfies Record<Vocal, Tag>;
/** 人声派生标签 id → 人声；不是人声标签时为 undefined */
export const vocalOfTag = (id: string) =>
  (Object.keys(vocalTags) as Vocal[]).find(
    (vocal) => vocalTags[vocal].id === id,
  );

export const isDerivedTag = (id: string) =>
  id === "unrecorded" ||
  id.startsWith("review-") ||
  vocalOfTag(id) !== undefined;

/**
 * 补上展示用的派生标签，不修改原快照：
 * - 没有可用资源的歌曲带「未收录」，方便打轴的人找还没做的歌
 * - 每条资源带审核状态标签和人声标签（按 vocal 字段）
 * - 有 UP 主编号的资源带 UP 主标签，名字取 UP 主表，没有记录时显示「UID 编号」
 * - 没挂到歌曲的资源各自生成一张卡片
 */
export function catalogForReading(snapshot: CatalogSnapshot): CatalogSnapshot {
  const tags = new Map(snapshot.tags.map((tag) => [tag.id, tag]));
  tags.set(unrecordedTag.id, unrecordedTag);
  for (const tag of Object.values(reviewTags)) tags.set(tag.id, tag);
  for (const tag of Object.values(vocalTags)) tags.set(tag.id, tag);
  const names = uploaderNames(snapshot);
  const recorded = new Set<string>();
  const videos = snapshot.videos.map((source) => {
    if (source.songId && source.available) recorded.add(source.songId);
    const video = {
      ...source,
      tagIds: [
        ...source.tagIds,
        reviewTags[source.status].id,
        vocalTags[source.vocal].id,
      ],
    };
    if (!video.uploaderMid) return video;
    const id = uploaderTagId(video.uploaderMid);
    if (!tags.has(id))
      tags.set(id, {
        id,
        name: uploaderName(names, video.uploaderMid),
        scope: "video",
        kind: "uploader",
        group: null,
        order: null,
        aliases: [],
        updatedAt: "",
      });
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
        keywords: [],
        groupId: null,
        note: "",
        status: video.status === "rejected" ? "excluded" : "active",
        tagIds: [],
        updatedAt: video.updatedAt,
        unattached: true,
      });
  return {
    version: snapshot.version,
    tags: [...tags.values()],
    songs,
    videos,
    uploaders: snapshot.uploaders,
  };
}

/** UP 主编号 → 显示名 */
export const uploaderNames = (snapshot: Pick<CatalogSnapshot, "uploaders">) =>
  new Map(snapshot.uploaders.map((item) => [item.mid, item.name]));

/** UP 主的显示名；没有记录或名字为空时显示「UID 编号」 */
export const uploaderName = (names: ReadonlyMap<number, string>, mid: number) =>
  names.get(mid) || "UID " + mid;
