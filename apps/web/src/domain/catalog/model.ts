import type {
  CatalogArtist,
  CatalogCategory,
  CatalogSong,
  CatalogUploader,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";

export type {
  SongStatus,
  VideoStatus,
  Vocal,
} from "@atlas/shared/rules/catalog";
export type SidebarScope = "song" | "resource";

// 分类：歌曲的挑歌维度，是一棵树（parentId 为空是顶层，同级按 order 再按名字排）
export type Category = CatalogCategory;
export type Artist = CatalogArtist;
export type Uploader = CatalogUploader;

// unattached：还没挂到歌曲的资源，以一张「歌曲」卡片展示，id 即资源 id
export interface Song extends CatalogSong {
  readonly unattached?: true;
}

// 资源没有标签：人声是 vocal 字段，UP 主是 uploaderMid，LIVE 之类写进 keywords
export interface Resource extends CatalogVideo {
  readonly url: string;
}

export interface CatalogSnapshot {
  readonly epoch?: string;
  readonly uploadersUpdatedAt?: string | null;
  readonly version: string;
  readonly categories: readonly Category[];
  readonly artists: readonly Artist[];
  readonly songs: readonly Song[];
  readonly videos: readonly Resource[];
  readonly uploaders: readonly Uploader[];
}

export const emptyCatalog: CatalogSnapshot = {
  version: "0",
  categories: [],
  artists: [],
  songs: [],
  videos: [],
  uploaders: [],
};
