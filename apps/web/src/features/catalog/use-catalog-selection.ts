import { computed, shallowRef, watch } from "vue";
import type { Ref } from "vue";
import type { CatalogPick } from "../../domain/catalog/selection.ts";
import { pickKey } from "../../domain/catalog/selection.ts";
import type { CatalogResult } from "../../domain/catalog/search.ts";
import { resourceUnavailable } from "../../domain/catalog/resources.ts";

export function useCatalogSelection(
  results: Readonly<Ref<readonly CatalogResult[]>>,
  batch: Ref<boolean>,
  editing: () => boolean,
) {
  const picks = shallowRef<ReadonlyMap<string, CatalogPick>>(new Map());
  const songs = computed(
    () =>
      [...picks.value.values()].filter((item) => item.kind === "track").length,
  );
  const videos = computed(() => picks.value.size - songs.value);

  function clear() {
    picks.value = new Map();
  }
  function leave() {
    batch.value = false;
    clear();
  }
  function toggleBatch() {
    batch.value = !batch.value;
    clear();
  }
  function pick(item: CatalogPick, checked: boolean) {
    const next = new Map(picks.value),
      key = pickKey(item);
    if (checked) next.set(key, item);
    else next.delete(key);
    if (item.kind === "track" && (editing() || !checked)) {
      const entry = results.value.find(({ song }) => song.id === item.id);
      if (entry)
        for (const video of resources(entry)) {
          const resource = { kind: "video" as const, id: video.id };
          if (checked) next.set(pickKey(resource), resource);
          else next.delete(pickKey(resource));
        }
    }
    picks.value = next;
  }
  function resources(entry: CatalogResult) {
    return entry.versions
      .flatMap((version) => version.resources)
      .filter((item) => editing() || !resourceUnavailable(item));
  }
  function addResources(next: Map<string, CatalogPick>, entry: CatalogResult) {
    for (const item of resources(entry)) {
      const pick = { kind: "video" as const, id: item.id };
      next.set(pickKey(pick), pick);
    }
  }
  function pickResources(entries: readonly CatalogResult[]) {
    const next = new Map(picks.value);
    for (const entry of entries) addResources(next, entry);
    picks.value = next;
  }
  function pickTracks(entries: readonly CatalogResult[]) {
    const next = new Map(picks.value);
    for (const entry of entries) {
      if (!editing() && !resources(entry).length) continue;
      const item = { kind: "track" as const, id: entry.song.id };
      next.set(pickKey(item), item);
      if (editing()) addResources(next, entry);
    }
    picks.value = next;
  }
  function clearCompleted(completed: readonly CatalogPick[]) {
    const next = new Map(picks.value);
    for (const item of completed) next.delete(pickKey(item));
    picks.value = next;
  }
  watch(results, (entries) => {
    if (!picks.value.size) return;
    const allowed = new Set<string>();
    for (const entry of entries) {
      const usable = resources(entry);
      if (editing() || usable.length) allowed.add("track:" + entry.song.id);
      for (const item of usable) allowed.add("video:" + item.id);
    }
    picks.value = new Map([...picks.value].filter(([key]) => allowed.has(key)));
  });

  return {
    batch,
    picks,
    songs,
    videos,
    clear,
    leave,
    toggleBatch,
    pick,
    pickTracks,
    pickResources,
    clearCompleted,
  };
}
