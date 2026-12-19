import { videoUrl } from "@atlas/shared/rules/catalog";
import type {
  CatalogDocument,
  CatalogUploader,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";
import type {
  Artist,
  CatalogSnapshot,
  Category,
  Resource,
  Song,
} from "./model.ts";
import { distinctPartTitle } from "./resources.ts";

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
 * 分类按接口的格式补齐：本地示例曲库或旧数据可能缺少上级、位置、别名
 * @param item 已确认有 id 和 name 的分类
 */
const readCategory = (item: Record<string, unknown>): Category => ({
  id: item.id as string,
  name: item.name as string,
  aliases: strings(item.aliases) ? (item.aliases as string[]) : [],
  parentId:
    typeof item.parentId === "string" && item.parentId !== item.id
      ? item.parentId
      : null,
  position: Number.isInteger(item.position) ? (item.position as number) : 0,
  updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
});

const readArtist = (item: Record<string, unknown>): Artist => ({
  id: item.id as string,
  name: item.name as string,
  aliases: strings(item.aliases) ? (item.aliases as string[]) : [],
  updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
});

/**
 * 校验接口返回的曲库并补上视频链接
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
    (value.artists !== undefined && !list(value.artists, named)) ||
    !list(
      songs,
      (song) =>
        typeof song.id === "string" &&
        strings(song.categoryIds) &&
        strings(song.artists) &&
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
    ...(typeof value.epoch === "string" && { epoch: value.epoch }),
    ...((typeof value.uploadersUpdatedAt === "string" ||
      value.uploadersUpdatedAt === null) && {
      uploadersUpdatedAt: value.uploadersUpdatedAt,
    }),
    categories: (categories as unknown as Record<string, unknown>[]).map(
      readCategory,
    ),
    artists: Array.isArray(value.artists)
      ? (value.artists as Record<string, unknown>[]).map(readArtist)
      : [],
    songs: songs.map((song) => ({
      ...song,
      // 本地示例曲库可能没有关键词
      keywords: song.keywords ?? [],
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
});

/**
 * 补上展示用的卡片，不修改原快照：没挂到歌曲的资源各自生成一张卡片
 * （侧栏的人声、UP 主、审核状态、曲目资源和链接状态都按字段现算，见 facets.ts）
 */
export function catalogForReading(snapshot: CatalogSnapshot): CatalogSnapshot {
  const songs: Song[] = [...snapshot.songs];
  for (const video of snapshot.videos)
    if (!video.songId) {
      const part = distinctPartTitle(video);
      songs.push({
        id: video.id,
        title: video.title || part,
        artists: [],
        aliases: part && video.title.trim() ? [part] : [],
        keywords: [],
        groupId: null,
        note: "",
        status: video.status === "rejected" ? "excluded" : "active",
        categoryIds: [],
        updatedAt: video.updatedAt,
        unattached: true,
      });
    }
  return { ...snapshot, songs };
}

/** UP 主编号 → 显示名 */
export const uploaderNames = (snapshot: Pick<CatalogSnapshot, "uploaders">) =>
  new Map(snapshot.uploaders.map((item) => [item.mid, item.name]));

/** UP 主的显示名；没有记录或名字为空时显示「UID 编号」 */
export const uploaderName = (names: ReadonlyMap<number, string>, mid: number) =>
  names.get(mid) || "UID " + mid;
