import type { CatalogIndex } from "@/domain/catalog/index.ts";

export interface TaskSelection {
  readonly songs: ReadonlySet<string>;
  readonly resources: ReadonlySet<string>;
}

export function emptyTaskSelection(): TaskSelection {
  return { songs: new Set(), resources: new Set() };
}

export function resourcesForSong(index: CatalogIndex, song: string) {
  return (index.versionsBySong.get(song) ?? []).flatMap(
    (version) => index.resourcesByVersion.get(version.id) ?? [],
  );
}

export function chooseTaskSongs(
  selection: TaskSelection,
  ids: readonly string[],
  checked = true,
): TaskSelection {
  const songs = new Set(selection.songs);
  for (const id of ids) {
    if (checked) songs.add(id);
    else songs.delete(id);
  }
  return { songs, resources: selection.resources };
}

export function chooseTaskResource(
  index: CatalogIndex,
  selection: TaskSelection,
  id: string,
  checked: boolean,
): TaskSelection {
  const songs = new Set(selection.songs),
    resources = new Set(selection.resources);
  const owner = index.songIdByItem.get(id);
  if (owner && songs.delete(owner)) {
    for (const resource of resourcesForSong(index, owner))
      resources.add(resource.id);
  }
  if (checked) resources.add(id);
  else resources.delete(id);
  return { songs, resources };
}

export function taskTargets(index: CatalogIndex, selection: TaskSelection) {
  const songs = new Set(selection.songs),
    resources = new Set(selection.resources);
  for (const id of selection.resources) {
    const owner = index.songIdByItem.get(id);
    if (owner) songs.add(owner);
  }
  for (const id of selection.songs)
    for (const item of resourcesForSong(index, id)) resources.add(item.id);
  return { songs, resources };
}
