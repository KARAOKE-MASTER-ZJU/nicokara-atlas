import { computed, ref, shallowRef, watch } from "vue";
import type { CatalogIndex } from "../../domain/catalog/index.ts";
import type { FilterDimension } from "../../domain/catalog/facets.ts";
import {
  countFilterOptions,
  makeFilterGroups,
  placeTag,
} from "../../domain/catalog/facets.ts";
import {
  countCatalogTags,
  searchCatalog,
} from "../../domain/catalog/search.ts";
import {
  chooseTaskResource,
  chooseTaskSongs,
  emptyTaskSelection,
  taskTargets,
} from "../../domain/tasks/selection.ts";

const pageLength = 30;

export function useResourceWorkspace(
  index: () => CatalogIndex,
  resetScroll: () => void,
) {
  const query = ref(""),
    tagQuery = ref(""),
    dimension = ref<FilterDimension>("attributes");
  const filters = shallowRef<ReadonlySet<string>>(new Set());
  const selection = shallowRef(emptyTaskSelection());
  const expanded = shallowRef<ReadonlySet<string>>(new Set());
  const onlySelected = ref(false),
    page = ref(1);

  const targets = computed(() => taskTargets(index(), selection.value));
  const deleted = computed(
    () => index().tags.get("settings-sidebar-groups")?.deletedGroups,
  );
  const tags = computed(
    () =>
      new Map(
        [...index().tags].filter(([, tag]) => {
          if (tag.id === "settings-sidebar-groups") return true;
          const place = placeTag(tag, deleted.value);
          return (
            !tag.mergedInto &&
            (place.scope === "song" || place.dimension === "uploaders")
          );
        }),
      ),
  );
  const chosen = computed(() =>
    [...filters.value].filter((id) => tags.value.has(id)),
  );

  const unfiltered = computed(() =>
    searchCatalog(index(), "", [], { includeVersionless: true }),
  );
  const baseline = computed(() =>
    countCatalogTags(index(), unfiltered.value, true),
  );

  function filter(ids: readonly string[]) {
    const results =
      ids.length || query.value.trim()
        ? searchCatalog(index(), query.value, ids, { includeVersionless: true })
        : unfiltered.value;
    return onlySelected.value
      ? results.filter((row) => targets.value.songs.has(row.song.id))
      : results;
  }

  const results = computed(() => filter(chosen.value));
  const pageCount = computed(() =>
    Math.max(1, Math.ceil(results.value.length / pageLength)),
  );
  const currentPage = computed(() => Math.min(page.value, pageCount.value));
  const rows = computed(() =>
    results.value.slice(
      (currentPage.value - 1) * pageLength,
      currentPage.value * pageLength,
    ),
  );
  const counts = computed(() => {
    const selected = new Map<FilterDimension, number>();
    for (const id of chosen.value) {
      const tag = tags.value.get(id);
      if (!tag) continue;
      const type = placeTag(tag, deleted.value).dimension;
      selected.set(type, (selected.get(type) ?? 0) + 1);
    }
    return selected;
  });
  function countsFor(rows: typeof unfiltered.value) {
    return rows === unfiltered.value
      ? baseline.value
      : countCatalogTags(index(), rows, true);
  }
  const countsForGroup = computed(() =>
    countFilterOptions(
      tags.value,
      chosen.value,
      countsFor(results.value),
      (ids) => countsFor(filter(ids)),
    ),
  );
  const groups = computed(() =>
    makeFilterGroups(
      tags.value,
      filters.value,
      tagQuery.value,
      dimension.value,
      baseline.value,
      { countsForGroup: countsForGroup.value },
    ),
  );
  const chips = computed(() =>
    chosen.value.map((id) => ({ id, name: tags.value.get(id)?.name ?? id })),
  );
  const manualTarget = computed(() =>
    selection.value.songs.size === 1 && targets.value.songs.size === 1
      ? selection.value.songs.values().next().value
      : undefined,
  );

  function nextPage(current: number) {
    page.value = Math.max(1, Math.min(pageCount.value, current));
    resetScroll();
  }
  watch([query, onlySelected], () => nextPage(1));
  watch(pageCount, (max) => {
    if (page.value > max) page.value = max;
  });

  function chooseTag(id: string, checked: boolean) {
    const next = new Set(filters.value);
    if (checked) next.add(id);
    else next.delete(id);
    filters.value = next;
    nextPage(1);
  }
  function clearFilters() {
    filters.value = new Set();
    tagQuery.value = "";
    nextPage(1);
  }
  function expand(id: string) {
    const next = new Set(expanded.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded.value = next;
  }
  function chooseSong(id: string, checked: boolean) {
    selection.value = chooseTaskSongs(selection.value, [id], checked);
  }
  function chooseResource(id: string, checked: boolean) {
    selection.value = chooseTaskResource(index(), selection.value, id, checked);
  }
  function chooseAll() {
    selection.value = chooseTaskSongs(
      selection.value,
      results.value.map(({ song }) => song.id),
    );
  }
  function clearSelection() {
    selection.value = emptyTaskSelection();
  }

  return {
    query,
    tagQuery,
    dimension,
    filters,
    selection,
    expanded,
    onlySelected,
    targets,
    results,
    pageCount,
    currentPage,
    rows,
    counts,
    groups,
    chips,
    manualTarget,
    chooseTag,
    clearFilters,
    expand,
    chooseSong,
    chooseResource,
    chooseAll,
    clearSelection,
    nextPage,
  };
}
