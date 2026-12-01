import type {CatalogSnapshot, Resource, SongVersion, Tag} from './model.ts'
import {foldText} from './text.ts'

function groupBy<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return groups
}

export interface CatalogIndex {
  readonly snapshot: CatalogSnapshot
  readonly tags: ReadonlyMap<string, Tag>
  readonly versionsBySong: ReadonlyMap<string, readonly SongVersion[]>
  readonly resourcesByVersion: ReadonlyMap<string, readonly Resource[]>
  readonly songTitles: ReadonlyMap<string, string>
  readonly resourceTitles: ReadonlyMap<string, string>
}

export function indexCatalog(snapshot: CatalogSnapshot): CatalogIndex {
  return {
    snapshot,
    tags: new Map(snapshot.tags.map(tag => [tag.id, tag])),
    versionsBySong: groupBy(snapshot.versions, version => version.trackId),
    resourcesByVersion: groupBy(snapshot.videos, resource => resource.songVersionId),
    songTitles: new Map(snapshot.tracks.map(song => [song.id, foldText(song.title)])),
    resourceTitles: new Map(snapshot.videos.map(resource => [resource.id, foldText(resource.title)])),
  }
}
