/** Shared shapes used by checked runtime modules. Extra persisted metadata is preserved. */
export interface Tag {
  id: string;
  name: string;
  category?: string;
  scope?: "track" | "songVersion" | "video" | "custom";
  mergedInto?: string;
  tagIds?: string[];
}
export interface Track {
  id: string;
  tagIds?: string[];
}
export interface SongVersion {
  id: string;
  trackId: string;
  displayName: string;
  tagIds?: string[];
}
export interface Library {
  tags: Tag[];
  tracks: Track[];
  versions: SongVersion[];
}
