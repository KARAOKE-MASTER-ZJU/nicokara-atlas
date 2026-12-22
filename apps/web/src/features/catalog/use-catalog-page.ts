import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useFavoriteDrag } from "@/features/favorites/use-favorite-drag.ts";
import { useFavoriteOrder } from "@/features/favorites/use-favorite-order.ts";
import { useCatalogSelection } from "./use-catalog-selection.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "./catalog-store.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import { useKtvStore } from "@/features/ktv/ktv-store.ts";
import { useCatalogBrowse } from "./use-catalog-browse.ts";
import { useNotice } from "@/composables/notice.ts";
import {
  groupFavoriteItems,
  projectFavorites,
} from "@/domain/favorites/order.ts";
import { searchCatalog } from "@/domain/catalog/search.ts";
import { categoryFacet, unrecordedFacet } from "@/domain/catalog/facets.ts";
import { sortedResources } from "@/domain/catalog/resources.ts";
import { pickKey } from "@/domain/catalog/selection.ts";
import { buildKtvChoices } from "@/domain/ktv/requests.ts";
import { copyResourceText } from "@/services/browser/resource-actions.ts";
import { errorMessage } from "@/services/api/http.ts";
import type FilterDrawer from "@/components/ui/FilterDrawer.vue";
import type FavoriteDialogs from "@/features/favorites/FavoriteDialogs.vue";
import type { Resource } from "@/domain/catalog/model.ts";
import type { CatalogResult } from "@/domain/catalog/search.ts";
import { useSubmissionStore } from "@/features/submissions/submission-store.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import { useEditingUi } from "@/features/editing/editing-ui.ts";

type CatalogPage = Readonly<{ view: "library" | "favorites" }>;
interface CatalogEvents {
  (event: "requireAccount"): void;
  (event: "connectKtv", after: () => void): void;
}

export function useCatalogPage(props: CatalogPage, emit: CatalogEvents) {
  const account = useAccountStore(),
    favorites = useFavoritesStore(),
    catalog = useCatalogStore(),
    ktv = useKtvStore();
  const notify = useNotice(),
    edit = useEditingStore(),
    ui = useEditingUi(),
    submissions = useSubmissionStore();
  const order = useFavoriteOrder();
  const drag = useFavoriteDrag(order.move);
  const { draft, inputError, saveError } = order;
  const { lifted, target: dropTarget } = drag;
  const favoritePage = computed(() => props.view === "favorites");
  const groups = computed(() =>
    groupFavoriteItems(favorites.active.itemIds, catalog.index.songIdByItem),
  );
  const confirmedOrder = computed(() => [...groups.value.keys()]);
  const ordering = computed(() => favoritePage.value && Boolean(draft.value));
  const ranks = computed(
    () => new Map(draft.value?.order.map((id, index) => [id, index])),
  );
  const editing = () => edit.active;
  const batch = ref(false);
  const {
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
  } = useCatalogBrowse(
    (results) =>
      favoritePage.value
        ? projectFavorites(
            results,
            favorites.activeIds,
            draft.value?.order ?? confirmedOrder.value,
          )
        : results,
    () => edit.index,
    editing,
    () => !favoritePage.value,
  );
  const selection = useCatalogSelection(results, batch, editing);
  const { picks, songs: selectedSongs, videos: selectedVideos } = selection;
  const time = Date.now();
  const editPicks = computed(() =>
    editing() ? [...picks.value.values()] : [],
  );
  const batchChoices = computed(() =>
    batch.value && !editing()
      ? buildKtvChoices(
          results.value,
          [...picks.value.values()],
          favorites.preferences,
          time,
          ktv.rejected,
        )
      : [],
  );
  const positions = computed(
    () =>
      new Map(
        batchChoices.value.flatMap((choice, i) =>
          choice.picks.map((pick) => [pickKey(pick), i + 1] as const),
        ),
      ),
  );
  const batchContext = computed(() =>
    batch.value
      ? { picks: picks.value, positions: positions.value }
      : undefined,
  );
  const ktvContext = computed(() =>
    ktv.room?.username
      ? { activeId: ktv.activeVideo, rejected: ktv.rejected }
      : undefined,
  );
  const drawer = useTemplateRef<InstanceType<typeof FilterDrawer>>("drawer");
  const dialogs =
    useTemplateRef<InstanceType<typeof FavoriteDialogs>>("favoriteDialogs");
  const list = useTemplateRef<HTMLDivElement>("list");
  const media = window.matchMedia("(max-width: 960px)");
  const narrow = ref(media.matches);
  const drawerOpen = ref(false);

  function updateViewport(event: MediaQueryListEvent) {
    narrow.value = event.matches;
  }
  onMounted(() => media.addEventListener("change", updateViewport));
  onBeforeUnmount(() => media.removeEventListener("change", updateViewport));
  watch(
    () => props.view,
    () => {
      drag.cancel();
      selection.leave();
    },
  );
  watch(
    () => favorites.active.id,
    () => {
      if (draft.value) cancelOrder();
    },
  );
  watch(
    () => account.epoch,
    () => {
      cancelOrder();
      selection.leave();
    },
  );
  watch(() => ktv.completedPicks, selection.clearCompleted);
  watch(
    () => favorites.loadError,
    (message) => {
      if (message) notify(message, "error");
    },
  );

  watch(editPicks, (items) => {
    ui.selection.value = items;
  });
  watch(
    results,
    (items) => {
      ui.visibleVideos.value = new Set(
        items.flatMap((item) => item.resources.map((video) => video.id)),
      );
    },
    { immediate: true },
  );
  watch(editing, () => {
    selection.leave();
    ui.dragged.value = "";
    ui.draggedVideos.value = [];
    ui.close();
  });
  watch(
    ui.mergedCategory,
    (value) => {
      if (value)
        replaceFilter(categoryFacet(value.source), categoryFacet(value.target));
    },
    { flush: "sync" },
  );

  function openDrawer(event: MouseEvent) {
    if (event.currentTarget instanceof HTMLElement)
      void drawer.value?.open(event.currentTarget);
  }
  function setPageSize(event: Event) {
    if (event.currentTarget instanceof HTMLSelectElement)
      resizePage(Number(event.currentTarget.value));
  }
  function goToPage(value: number) {
    navigate(value);
    window.scrollTo({ top: 0 });
  }
  async function copy(value: string, complete: boolean) {
    const success = await copyResourceText(value);
    if (success) notify(complete ? "已复制完整视频分享文本" : "已复制链接");
    else notify("复制失败，请手动复制", "error");
  }

  function requireAccount() {
    if (account.profile) return true;
    emit("requireAccount");
    return false;
  }

  async function changeFavorite(id: string) {
    if (!requireAccount()) return;
    if (favoritePage.value) {
      void dialogs.value?.showPicker([id]);
      return;
    }
    try {
      await favorites.toggleFavorite(id);
    } catch (error) {
      notify("收藏同步失败：" + errorMessage(error), "error");
    }
  }

  async function batchFavorite() {
    if (!requireAccount()) return;
    const ids = [...picks.value.values()].map((item) => item.id);
    if (favoritePage.value) {
      void dialogs.value?.showPicker(ids);
      return;
    }
    if (ids.every((id) => favorites.favoriteIds.has(id))) {
      notify("所选内容已在收藏中");
      return;
    }
    try {
      if (await favorites.setFavorites(ids, true)) notify("已添加收藏");
    } catch (error) {
      notify("批量收藏同步失败：" + errorMessage(error), "error");
    }
  }

  function pickEditResources(rows: readonly CatalogResult[]) {
    selection.pickResources(rows);
    for (const row of rows) expanded.value.add(row.song.id);
  }
  function resetAfterRestore(size?: number) {
    query.value = "";
    clearFilters();
    expanded.value.clear();
    selection.leave();
    if (size !== undefined) resizePage(size);
  }
  async function locateSong(songId: string) {
    const song = edit.index.songs.get(songId);
    if (!song) {
      notify("曲库里没有找到这首歌", "error");
      return;
    }
    clearFilters();
    if (!edit.index.resourcesBySong.get(songId)?.length && hideEmpty.value)
      chooseFilter(unrecordedFacet, true);
    query.value = song.title;
    await nextTick();
    const index = results.value.findIndex((item) => item.song.id === songId);
    if (index >= 0) {
      navigate(Math.floor(index / pageSize.value) + 1);
      await nextTick();
    }
    list.value
      ?.querySelector<HTMLElement>(`[data-track-id="${CSS.escape(songId)}"]`)
      ?.scrollIntoView({ block: "center" });
  }

  function reportResource(resource: Resource) {
    if (!requireAccount()) return;
    submissions.openReport(resource);
  }

  async function preferResource(track: string, resource: string) {
    if (!requireAccount()) return;
    try {
      const value = await favorites.togglePreference(track, resource);
      if (value !== undefined)
        notify(value ? "已设为偏好资源" : "已取消偏好资源");
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  }

  function selectCollection(id: string) {
    if (ordering.value || favorites.active.id === id) return;
    favorites.select(id);
    navigate(1);
    selection.leave();
  }

  function startOrder() {
    if (groups.value.size < 2 || favorites.busy) return;
    order.start(favorites.active, groups.value, expanded.value);
    selection.leave();
    expanded.value = new Set();
  }
  function cancelOrder() {
    drag.cancel();
    const previous = order.cancel();
    if (previous) expanded.value = new Set(previous);
  }
  async function saveOrder() {
    const previous = await order.save(favorites.reorder);
    if (!previous) return;
    expanded.value = new Set(previous);
    navigate(1);
    notify("合集顺序已保存");
  }
  function preserveOrderFocus(change: () => void) {
    const control = document.activeElement;
    const editor = control instanceof HTMLInputElement ? control : undefined;
    const range = editor
      ? ([editor.selectionStart, editor.selectionEnd] as const)
      : undefined;
    change();
    if (!(control instanceof HTMLElement) || !list.value?.contains(control))
      return;
    const row = control.closest<HTMLElement>("[data-track-id]");
    void nextTick(() => {
      const focus =
        control instanceof HTMLButtonElement && control.disabled
          ? row?.querySelector<HTMLElement>(".favorite-order-handle")
          : control;
      if (!focus?.isConnected || focus === document.activeElement) return;
      focus.focus({ preventScroll: true });
      if (editor && range && range[0] !== null && range[1] !== null)
        editor.setSelectionRange(range[0], range[1]);
    });
  }
  function moveByRank(id: string, rank: number) {
    const target = draft.value?.order[rank];
    if (!target) return;
    preserveOrderFocus(() =>
      order.move(id, target, rank > (ranks.value.get(id) ?? 0)),
    );
  }

  function queueTrack(id: string) {
    const song = catalog.index.songs.get(id);
    if (!song) return;
    void ktv.addTrack(
      id,
      song.title,
      sortedResources(catalog.index.resourcesBySong.get(id) ?? []),
      favorites.preferences.get(id),
    );
  }
  function queueVideo(id: string) {
    const video = catalog.index.snapshot.videos.find((item) => item.id === id);
    if (!video) return;
    const song = catalog.index.songs.get(
      catalog.index.songIdByItem.get(id) ?? "",
    );
    void ktv.addVideo({ video, trackTitle: song?.title ?? "" });
  }
  function queueSelection(all: boolean) {
    const choices = all
      ? buildKtvChoices(
          searchCatalog(catalog.index, "", []),
          favorites.active.itemIds,
          favorites.preferences,
          time,
          ktv.rejected,
        )
      : batchChoices.value;
    const start = () => {
      void ktv.queueBatch(choices);
    };
    if (ktv.room?.username) start();
    else if (choices.length) emit("connectKtv", start);
    else notify("所选内容没有可点歌的 B 站资源");
  }

  return {
    edit,
    favorites,
    ktv,
    order,
    notify,
    drawer,
    dialogs,
    list,
    narrow,
    drawerOpen,
    time,
    favoritePage,
    groups,
    draft,
    ordering,
    ranks,
    inputError,
    saveError,
    lifted,
    dropTarget,
    ktvContext,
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
    toggle,
    toggleAll,
    batch,
    selectedSongs,
    selectedVideos,
    editPicks,
    batchChoices,
    batchContext,
    selection,
    openDrawer,
    setPageSize,
    goToPage,
    copy,
    changeFavorite,
    batchFavorite,
    pickEditResources,
    resetAfterRestore,
    locateSong,
    reportResource,
    preferResource,
    selectCollection,
    startOrder,
    cancelOrder,
    saveOrder,
    preserveOrderFocus,
    moveByRank,
    queueTrack,
    queueVideo,
    queueSelection,
    drag,
  };
}
