import type {
  CatalogSong,
  CatalogUploader,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";

export type { SongStatus, VideoStatus } from "@atlas/shared/rules/catalog";
export type SidebarScope = "song" | "resource";

/**
 * 网页内部仍用「标签」表示侧栏的筛选项（过渡做法，6b 换成分类树）：
 * 服务器的分类读进来是 scope "song"、kind "series" 的标签（parentId 原样保留）；
 * 其余都是网页派生的筛选项（人声、UP 主、审核状态），服务器不存
 */
export type TagScope = "song" | "video";
export type TagKind =
  "series" | "performer" | "attribute" | "custom" | "uploader";
export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly scope: TagScope;
  readonly kind: TagKind;
  // 侧栏分组名；为空时按 kind 使用默认分组
  readonly group: string | null;
  // 同组内的手动排序，越小越靠前；为空排在最后
  readonly order: number | null;
  readonly aliases: readonly string[];
  // 分类的上级（只有来自服务器的分类有）
  readonly parentId?: string | null;
  readonly updatedAt: string;
}
export type Uploader = CatalogUploader;

// unattached：还没挂到歌曲的资源，以一张「歌曲」卡片展示，id 即资源 id
// tagIds：歌曲的分类（服务器的 categoryIds）；网页派生的筛选项另外算
export interface Song extends Omit<CatalogSong, "categoryIds"> {
  readonly tagIds: readonly string[];
  readonly unattached?: true;
}

// tagIds：只有网页派生的筛选项（人声、UP 主、审核状态），资源本身没有分类
export interface Resource extends CatalogVideo {
  readonly url: string;
  readonly tagIds: readonly string[];
}

export interface CatalogSnapshot {
  readonly version: string;
  readonly tags: readonly Tag[];
  readonly songs: readonly Song[];
  readonly videos: readonly Resource[];
  readonly uploaders: readonly Uploader[];
}

export const emptyCatalog: CatalogSnapshot = {
  version: "0",
  tags: [],
  songs: [],
  videos: [],
  uploaders: [],
};
