export type TagScope = "track" | "songVersion" | "video" | "custom";
export type SidebarScope = "song" | "resource" | "shared";

export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly scope: TagScope;
  readonly category?: string;
  readonly status?: string;
  readonly aliases?: readonly string[];
  readonly sidebarScope?: SidebarScope;
  readonly sidebarGroup?: string;
  readonly sidebarOrder?: number;
  readonly mergedInto?: string;
  readonly userEdited?: boolean;
  readonly deletedGroups?: Partial<Record<SidebarScope, readonly string[]>>;
}

interface TaggedRecord {
  readonly id: string;
  readonly tagIds: readonly string[];
}

export interface Song extends TaggedRecord {
  readonly title: string;
  readonly aliases: readonly string[];
  readonly importReview?: { readonly status?: string };
}

export interface SongVersion extends TaggedRecord {
  readonly trackId: string;
  readonly displayName: string;
  readonly bandoriCoverSource?: unknown;
  readonly bandoriCoverCredits?: readonly {
    readonly performerNames: readonly string[];
  }[];
}

export interface Resource extends TaggedRecord {
  readonly songVersionId: string;
  readonly title: string;
  readonly url: string;
  readonly platform?: string;
  readonly duration?: string | number;
  readonly uploader?: string;
  readonly uploaderId?: number | string;
  readonly available?: boolean;
  readonly resourceCheck?: {
    readonly status?: string;
    readonly reasonCode?: string;
    readonly unavailableAt?: string;
    readonly checkedAt?: string;
  };
  readonly weightMetadata?: {
    readonly version?: string;
    readonly publishedDate?: number;
    readonly favorites?: number;
    readonly songCount?: number;
  };
}

export interface CatalogSnapshot {
  readonly tags: readonly Tag[];
  readonly tracks: readonly Song[];
  readonly versions: readonly SongVersion[];
  readonly videos: readonly Resource[];
}

export const emptyCatalog: CatalogSnapshot = {
  tags: [],
  tracks: [],
  versions: [],
  videos: [],
};
