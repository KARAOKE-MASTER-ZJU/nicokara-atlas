import { computed, ref, watch, watchEffect } from "vue";
import {
  countFilterOptions,
  dimensionOf,
  filterDimensions,
  makeFilterGroups,
  unrecordedFacet,
} from "@/domain/catalog/facets.ts";
import type { FilterDimension } from "@/domain/catalog/facets.ts";
import { countFacets, searchCatalog } from "@/domain/catalog/search.ts";
import type { CatalogResult } from "@/domain/catalog/search.ts";
import { resourceUnavailable } from "@/domain/catalog/resources.ts";
import {
  readPreference,
  writePreference,
} from "@/services/storage/preferences.ts";
import type { CatalogIndex } from "@/domain/catalog/index.ts";

export const pageSizes = [20, 50, 100, 500, 1000];

export function useCatalogBrowse(
  project: (results: CatalogResult[]) => CatalogResult[],
  index: () => CatalogIndex,
  editing: () => boolean,
  // 收藏页按收藏显示，不隐藏没有资源的歌
  mayHideEmpty: () => boolean = () => true,
) {
  const query = ref("");
  // 侧栏筛选项的搜索词；已选项和排除项只在页面里（不写进网址），换曲库后不认识的会去掉。
  // 同一项不会既选中又排除
  const filterQuery = ref("");
  const selection = ref<string[]>([]);
  const exclusion = ref<string[]>([]);
  const selected = computed(() => new Set(selection.value));
  const excluded = computed(() => new Set(exclusion.value));
  const filtered = computed(() => [...selection.value, ...exclusion.value]);
  const chosen = computed(() => new Set(filtered.value));
  const dimension = ref<FilterDimension>("categories");
  let dimensionChosen = false;
  const page = ref(1);
  const storedSize = Number(readPreference("nicokara-page-size"));
  const pageSize = ref(pageSizes.includes(storedSize) ? storedSize : 50);
  const expanded = ref(new Set<string>());

  // 默认不显示还没有任何资源的歌，免得找歌时被一大片空卡片挡住；
  // 可以打开显示，编辑模式、收藏页和筛「无可用资源」时总是显示
  const showEmpty = ref(readPreference("nicokara-show-empty") === "1");
  const hideEmpty = computed(
    () =>
      !showEmpty.value &&
      !editing() &&
      mayHideEmpty() &&
      !selection.value.includes(unrecordedFacet),
  );
  const withoutEmpty = (list: CatalogResult[]) =>
    hideEmpty.value ? list.filter((item) => item.resources.length) : list;

  const everything = computed(() => project(searchCatalog(index(), "", [])));
  const unfiltered = computed(() => withoutEmpty(everything.value));
  const hasQuery = computed(() => Boolean(query.value.trim()));

  function searchAll(ids: readonly string[], without: readonly string[]) {
    return ids.length || without.length || hasQuery.value
      ? project(searchCatalog(index(), query.value, ids, without))
      : everything.value;
  }
  /**
   * 筛选项上的数字按显示出来的歌算；被隐藏的歌都没有资源、都带「无可用资源」，
   * 把它们加回「无可用资源」的数字里，选它时列出的就是这么多
   */
  function countsFor(shown: readonly CatalogResult[], hidden: number) {
    const counts = countFacets(index(), shown);
    const songs = counts.songs as Map<string, number>;
    if (hidden)
      songs.set(unrecordedFacet, (songs.get(unrecordedFacet) ?? 0) + hidden);
    return counts;
  }
  const baseline = computed(() =>
    countsFor(
      unfiltered.value,
      everything.value.length - unfiltered.value.length,
    ),
  );

  const allMatches = computed(() =>
    searchAll(selection.value, exclusion.value),
  );
  const results = computed(() =>
    filtered.value.length || hasQuery.value
      ? withoutEmpty(allMatches.value)
      : unfiltered.value,
  );
  // 这次搜索 / 筛选里因为没有资源而没显示的歌
  const hiddenEmpty = computed(() =>
    hideEmpty.value ? allMatches.value.length - results.value.length : 0,
  );
  const totals = computed(() => ({
    songs: results.value.length,
    resources: results.value.reduce(
      (sum, item) =>
        sum +
        item.resources.filter((resource) => !resourceUnavailable(resource))
          .length,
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

  const dimensionCounts = computed(() => {
    const counts = new Map<FilterDimension, number>();
    for (const id of filtered.value) {
      const facet = index().facets.get(id);
      if (!facet) continue;
      const key = dimensionOf(facet);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  });
  const countsForFacet = computed(() =>
    countFilterOptions(
      index().facets,
      selection.value,
      exclusion.value,
      results.value === unfiltered.value
        ? baseline.value
        : countsFor(results.value, hiddenEmpty.value),
      (ids, without) => {
        const matches = searchAll(ids, without);
        if (matches === everything.value) return baseline.value;
        const shown = withoutEmpty(matches);
        return countsFor(shown, matches.length - shown.length);
      },
    ),
  );
  const currentGroups = computed(() =>
    makeFilterGroups(
      index().facets,
      index().tree,
      chosen.value,
      filterQuery.value,
      dimension.value,
      baseline.value,
      { countsForFacet: countsForFacet.value, editing: editing() },
    ),
  );
  const chips = computed(() =>
    filtered.value.flatMap((id) => {
      const facet = index().facets.get(id);
      return facet
        ? [{ id, name: facet.name, excluded: excluded.value.has(id) }]
        : [];
    }),
  );

  watchEffect(() => {
    if (
      editing() ||
      dimensionChosen ||
      filtered.value.length ||
      filterQuery.value.trim() ||
      hasQuery.value ||
      currentGroups.value.length
    )
      return;
    const available = filterDimensions.find(
      (item) =>
        item.id !== dimension.value &&
        makeFilterGroups(
          index().facets,
          index().tree,
          chosen.value,
          filterQuery.value,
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
  // 曲库变了（保存、删除或合并分类）后，不认识的已选项和排除项去掉
  watch(
    () => index().facets,
    (facets) => {
      for (const list of [selection, exclusion])
        if (list.value.some((id) => !facets.has(id)))
          list.value = list.value.filter((id) => facets.has(id));
    },
  );

  function chooseDimension(next: FilterDimension) {
    dimensionChosen = true;
    dimension.value = next;
  }
  const withItem = (list: readonly string[], id: string, present: boolean) =>
    present
      ? [...new Set([...list, id])]
      : list.filter((value) => value !== id);
  function chooseFilter(id: string, checked: boolean) {
    selection.value = withItem(selection.value, id, checked);
    if (checked) exclusion.value = withItem(exclusion.value, id, false);
    page.value = 1;
  }
  /** 排除一项或取消排除；排除时同时取消它的选中 */
  function excludeFilter(id: string, value: boolean) {
    exclusion.value = withItem(exclusion.value, id, value);
    if (value) selection.value = withItem(selection.value, id, false);
    page.value = 1;
  }
  function setShowEmpty(value: boolean) {
    showEmpty.value = value;
    writePreference("nicokara-show-empty", value ? "1" : "0");
    page.value = 1;
  }
  function clearFilters() {
    selection.value = [];
    exclusion.value = [];
    filterQuery.value = "";
    page.value = 1;
  }
  /** 分类合并后，选着或排除着的被合并分类换成合并进去的那个；那个已经选中或排除时保持它的状态 */
  function replaceFilter(source: string, target: string) {
    const next = chosen.value.has(target) ? [] : [target];
    for (const list of [selection, exclusion])
      if (list.value.includes(source))
        list.value = list.value.flatMap((id) => (id === source ? next : [id]));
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
    filterQuery,
    selected,
    excluded,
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
    showEmpty,
    hideEmpty,
    hiddenEmpty,
    setShowEmpty,
    chooseDimension,
    chooseFilter,
    excludeFilter,
    clearFilters,
    replaceFilter,
    resizePage,
    navigate,
    toggle,
    toggleAll,
  };
}
