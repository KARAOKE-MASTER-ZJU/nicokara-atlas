import type {
  CatalogSnapshot,
  Resource,
  Song,
  SongVersion,
  Tag,
} from "@/domain/catalog/model.ts";

type Editable<T> = { -readonly [K in keyof T]: T[K] };

export type EditingTag = Editable<Tag> & { sidebarOrder?: number };
export type EditingSong = Editable<Song> & { additionalIds?: string[] };
export type EditingVersion = Editable<SongVersion> & { note?: string };
export type EditingResource = Editable<Resource> & {
  note?: string;
  reviewEligible?: boolean;
};

export interface LibraryDraft {
  tags: EditingTag[];
  tracks: EditingSong[];
  versions: EditingVersion[];
  videos: EditingResource[];
}

export function draftFrom(snapshot: CatalogSnapshot): LibraryDraft {
  return structuredClone({
    tags: [...snapshot.tags],
    tracks: [...snapshot.tracks],
    versions: [...snapshot.versions],
    videos: [...snapshot.videos],
  });
}

export interface OwnedFavorites {
  readonly owner: string;
  readonly ids: readonly string[];
}

export function favoritesForOwner(
  current: readonly string[],
  owner: string | null | undefined,
  backup: readonly string[],
  backupOwner: string | null | undefined,
) {
  if (!owner || backupOwner !== owner) return current;
  return [...backup];
}
