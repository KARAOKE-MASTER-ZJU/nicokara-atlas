import { computed, ref, watch, watchEffect } from "vue";
import {
  countFilterOptions,
  filterDimensions,
  makeFilterGroups,
  placeTag,
} from "../../domain/catalog/facets.ts";
import type { FilterDimension } from "../../domain/catalog/facets.ts";
import {
  countCatalogTags,
  searchCatalog,
} from "../../domain/catalog/search.ts";
import type { CatalogResult } from "../../domain/catalog/search.ts";
import { resourceUnavailable } from "../../domain/catalog/resources.ts";
import {
  readPreference,
  writePreference,
} from "../../services/storage/preferences.ts";
import type { CatalogIndex } from "../../domain/catalog/index.ts";

export const pageSizes = [20, 50, 100, 500, 1000];

export function useCatalogBrowse(
  project: (results: CatalogResult[]) => CatalogResult[],
  index: () => CatalogIndex,
  editing: () => boolean,
  manualOrder: () => boolean,
) {
  const query = ref("");
  const tagQuery = ref("");
  const selection = ref<string[]>([]);
  const selected = computed(() => new Set(selection.value));
  const dimension = ref<FilterDimension>("series");
  let dimensionChosen = false;
  const page = ref(1);
  const storedSize = Number(readPreference("nicokara-page-size"));
  const pageSize = ref(pageSizes.includes(storedSize) ? storedSize : 50);
  const expanded = ref(new Set<string>());

  const unfiltered = computed(() => project(searchCatalog(index(), "", [])));
  const baseline = computed(() =>
    countCatalogTags(index(), unfiltered.value, false),
  );
  const hasQuery = computed(() => Boolean(query.value.trim()));

  function findResults(ids: readonly string[]) {
    return ids.length || hasQuery.value
      ? project(searchCatalog(index(), query.value, ids))
      : unfiltered.value;
  }
  function countsFor(results: readonly CatalogResult[]) {
    return results === unfiltered.value
      ? baseline.value
      : countCatalogTags(index(), results, true);
  }

  const results = computed(() => findResults(selection.value));
  const totals = computed(() => ({
    songs: results.value.length,
    resources: results.value.reduce(
      (sum, item) =>
        sum +
        item.versions.reduce(
          (versionSum, version) =>
            versionSum +
            version.resources.filter(
              (resource) => !resourceUnavailable(resource),
            ).length,
          0,
        ),
      0,
    ),
  }));
  const pageCount = computed(() =>
    Math.max(1, Math.ceil(totals.value.songs / pageSize.value)),
  );
  const currentPage = computed(() => Math.min(pageCount.value, page.value));
  const entries = computed(() =>
    results.value.slice(
      (currentPage.value - 1) * pageSize.value,
      currentPage.value * pageSize.value,
    ),
  );
  const allExpanded = computed(
    () =>
      entries.value.length > 0 &&
      entries.value.every(({ song }) => expanded.value.has(song.id)),
  );

  const deletedGroups = computed(
    () => index().tags.get("settings-sidebar-groups")?.deletedGroups,
  );
  const dimensionCounts = computed(() => {
    const counts = new Map<FilterDimension, number>();
    for (const id of selection.value) {
      const tag = index().tags.get(id);
      if (!tag) continue;
      const key = placeTag(tag, deletedGroups.value).dimension;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  });
  const countsForGroup = computed(() =>
    countFilterOptions(
      index().tags,
      selection.value,
      countsFor(results.value),
      (ids) => countsFor(findResults(ids)),
    ),
  );
  const currentGroups = computed(() =>
    makeFilterGroups(
      index().tags,
      selected.value,
      tagQuery.value,
      dimension.value,
      baseline.value,
      {
        countsForGroup: countsForGroup.value,
        editing: editing(),
        manualOrder: manualOrder(),
      },
    ),
  );
  const chips = computed(() =>
    selection.value.map((id) => ({
      id,
      name: index().tags.get(id)?.name ?? id,
    })),
  );

  watchEffect(() => {
    if (
      editing() ||
      dimensionChosen ||
      selection.value.length ||
      tagQuery.value.trim() ||
      hasQuery.value ||
      currentGroups.value.length
    )
      return;
    const available = filterDimensions.find(
      (item) =>
        item.id !== dimension.value &&
        makeFilterGroups(
          index().tags,
          selected.value,
          tagQuery.value,
          item.id,
          baseline.value,
        ).length,
    );
    if (available) dimension.value = available.id;
  });
  watch(query, () => {
    page.value = 1;
  });
  watch(pageCount, (value) => {
    page.value = Math.min(page.value, value);
  });
  watch(
    () => index().tags,
    (tags) => {
      if (selection.value.some((id) => !tags.has(id)))
        selection.value = selection.value.filter((id) => tags.has(id));
    },
  );

  function chooseDimension(next: FilterDimension) {
    dimensionChosen = true;
    dimension.value = next;
  }
  function chooseTag(id: string, checked: boolean) {
    selection.value = checked
      ? [...new Set([...selection.value, id])]
      : selection.value.filter((value) => value !== id);
    page.value = 1;
  }
  function clearFilters() {
    selection.value = [];
    tagQuery.value = "";
    page.value = 1;
  }
  function replaceTag(source: string, target: string) {
    if (selection.value.includes(source))
      selection.value = [
        ...new Set(selection.value.map((id) => (id === source ? target : id))),
      ];
  }
  function resizePage(value: number) {
    if (!pageSizes.includes(value)) return;
    pageSize.value = value;
    writePreference("nicokara-page-size", String(value));
    page.value = 1;
    expanded.value.clear();
  }
  function navigate(value: number) {
    page.value = Math.max(1, Math.min(pageCount.value, value));
  }
  function toggle(id: string) {
    if (expanded.value.has(id)) expanded.value.delete(id);
    else expanded.value.add(id);
  }
  function toggleAll() {
    const close = allExpanded.value;
    for (const { song } of entries.value) {
      if (close) expanded.value.delete(song.id);
      else expanded.value.add(song.id);
    }
  }

  return {
    query,
    tagQuery,
    selected,
    dimension,
    currentGroups,
    dimensionCounts,
    chips,
    totals,
    pageCount,
    currentPage,
    pageSize,
    entries,
    expanded,
    allExpanded,
    results,
    chooseDimension,
    chooseTag,
    clearFilters,
    replaceTag,
    resizePage,
    navigate,
    toggle,
    toggleAll,
  };
}
