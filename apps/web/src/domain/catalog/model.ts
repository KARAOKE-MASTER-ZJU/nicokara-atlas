import type {
  CatalogSong,
  CatalogTag,
  CatalogUploader,
  CatalogVideo,
  TagKind as StoredTagKind,
} from "@atlas/shared/rules/catalog";

export type {
  SongStatus,
  VideoStatus,
  TagScope,
} from "@atlas/shared/rules/catalog";
export type SidebarScope = "song" | "resource";

// uploader 只出现在网页按 uploaderMid 派生的 UP 主筛选项上，服务器不存这种标签
export type TagKind = StoredTagKind | "uploader";
export type Tag = Omit<CatalogTag, "kind"> & { readonly kind: TagKind };
export type Uploader = CatalogUploader;

// unattached：还没挂到歌曲的资源，以一张「歌曲」卡片展示，id 即资源 id
export interface Song extends CatalogSong {
  readonly unattached?: true;
}

export interface Resource extends CatalogVideo {
  readonly url: string;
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
