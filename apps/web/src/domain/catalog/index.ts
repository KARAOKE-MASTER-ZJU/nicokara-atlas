import type { CatalogSnapshot, Resource, SongVersion, Tag } from "./model.ts";
import { foldText } from "./text.ts";

function groupBy<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

export interface CatalogIndex {
  readonly snapshot: CatalogSnapshot;
  readonly tags: ReadonlyMap<string, Tag>;
  readonly versionsBySong: ReadonlyMap<string, readonly SongVersion[]>;
  readonly resourcesByVersion: ReadonlyMap<string, readonly Resource[]>;
  readonly songIdByItem: ReadonlyMap<string, string>;
  readonly songTitles: ReadonlyMap<string, string>;
  readonly resourceTitles: ReadonlyMap<string, string>;
}

export function indexCatalog(snapshot: CatalogSnapshot): CatalogIndex {
  const songIdByItem = new Map(
    snapshot.tracks.map((song) => [song.id, song.id]),
  );
  for (const version of snapshot.versions)
    songIdByItem.set(version.id, version.trackId);
  for (const video of snapshot.videos) {
    const id = songIdByItem.get(video.songVersionId);
    if (id) songIdByItem.set(video.id, id);
  }
  return {
    snapshot,
    tags: new Map(snapshot.tags.map((tag) => [tag.id, tag])),
    versionsBySong: groupBy(snapshot.versions, (version) => version.trackId),
    resourcesByVersion: groupBy(
      snapshot.videos,
      (resource) => resource.songVersionId,
    ),
    songIdByItem,
    songTitles: new Map(
      snapshot.tracks.map((song) => [song.id, foldText(song.title)]),
    ),
    resourceTitles: new Map(
      snapshot.videos.map((resource) => [
        resource.id,
        foldText(resource.title),
      ]),
    ),
  };
}
