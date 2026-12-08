import type {
  CatalogSong,
  CatalogTag,
  CatalogVideo,
} from "@atlas/shared/rules/catalog";

export type {
  SongStatus,
  VideoStatus,
  TagKind,
  TagScope,
} from "@atlas/shared/rules/catalog";
export type SidebarScope = "song" | "resource";

export type Tag = CatalogTag;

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
}

export const emptyCatalog: CatalogSnapshot = {
  version: "0",
  tags: [],
  songs: [],
  videos: [],
};
