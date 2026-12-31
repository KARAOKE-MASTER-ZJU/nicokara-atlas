<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from "vue";
import CatalogSearch from "@/features/catalog/CatalogSearch.vue";
import FilterDrawer from "@/components/ui/FilterDrawer.vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import AtlasPager from "@/components/ui/AtlasPager.vue";
import FilterPanel from "@/components/ui/FilterPanel.vue";
import SongCard from "@/features/catalog/SongCard.vue";
import BatchToolbar from "@/features/catalog/BatchToolbar.vue";
import FavoriteCollectionsBar from "@/features/favorites/FavoriteCollectionsBar.vue";
import FavoriteDialogs from "@/features/favorites/FavoriteDialogs.vue";
import FavoriteOrderControls from "@/features/favorites/FavoriteOrderControls.vue";
import EditBatchToolbar from "@/features/editing/EditBatchToolbar.vue";
import CategoryCreator from "@/features/editing/CategoryCreator.vue";
import { useSidebarCategoryEditor } from "@/features/editing/use-sidebar-category-editor.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogPage } from "@/features/catalog/use-catalog-page.ts";
import { pageSizes } from "@/features/catalog/use-catalog-browse.ts";
import { subscribedUploaderFacets } from "@/domain/catalog/facets.ts";
import { listSubscriptions } from "@/services/api/subscriptions-client.ts";
import { errorMessage } from "@/services/api/http.ts";

const props = defineProps<{
  loading: boolean;
  view: "library" | "favorites";
  active: boolean;
}>();
const emit = defineEmits<{
  requireAccount: [];
  connectKtv: [after: () => void];
}>();
const {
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
} = useCatalogPage(props, emit);
const filterEditor = useSidebarCategoryEditor();
const account = useAccountStore();
const inlineFilters = computed(() => narrow.value && edit.active);
const showFilters = ref(false);
const editPanelHost = useTemplateRef("editPanelHost");
watch(inlineFilters, () => {
  showFilters.value = false;
});
// 只有管理员能读订阅列表。每次进入编辑模式重读一次，给「UP主」筛选项标出已订阅的
const subscribedUploaders = ref<ReadonlySet<string>>();
let subscriptionTicket = 0;
watch(
  () => account.isAdmin && edit.active,
  async (shown) => {
    const ticket = ++subscriptionTicket;
    subscribedUploaders.value = shown ? new Set() : undefined;
    if (!shown) return;
    try {
      const items = await listSubscriptions();
      if (ticket === subscriptionTicket)
        subscribedUploaders.value = subscribedUploaderFacets(items);
    } catch (cause) {
      if (ticket === subscriptionTicket)
        notify("读取订阅列表失败：" + errorMessage(cause), "error");
    }
  },
);
defineExpose({ resetAfterRestore, locateSong });
</script>

<template>
  <main
    v-show="active"
    class="main-grid atlas-frame"
    :aria-label="favoritePage ? '收藏' : '曲库'"
  >
    <div class="filter-sidebar">
      <Teleport
        v-if="drawer?.panelHost && editPanelHost"
        :to="inlineFilters ? editPanelHost : drawer.panelHost"
        :disabled="!narrow"
      >
        <FilterPanel
          v-model="filterQuery"
          :dimension="dimension"
          :counts="dimensionCounts"
          :groups="currentGroups"
          :selected="selected"
          :excluded="excluded"
          :in-drawer="narrow && !inlineFilters"
          :editor="filterEditor"
          :subscribed-uploaders="subscribedUploaders"
          @dimension="chooseDimension"
          @toggle="chooseFilter"
          @exclude="excludeFilter"
          @clear="clearFilters"
        >
          <template v-if="account.canCurate" #creator="{ created }"
            ><CategoryCreator @created="created"
          /></template>
        </FilterPanel>
      </Teleport>
    </div>
    <section class="content" aria-label="曲目目录">
      <FavoriteCollectionsBar
        v-if="favoritePage"
        :collections="favorites.collections"
        :active="favorites.active.id"
        :sorting="ordering"
        :sort-disabled="favorites.busy || groups.size < 2"
        :save-disabled="favorites.busy || Boolean(inputError)"
        :busy="favorites.busy"
        :queue-disabled="ktv.runningBatch || !favorites.active.itemIds.length"
        :issue="inputError || saveError"
        @choose="selectCollection"
        @create="dialogs?.showCreate()"
        @start-order="startOrder"
        @save-order="saveOrder"
        @cancel-order="cancelOrder"
        @queue="queueSelection(true)"
      />
      <div
        class="catalog-header"
        :id="favoritePage ? 'favorite-catalog-panel' : undefined"
        :role="favoritePage ? 'tabpanel' : undefined"
        :aria-label="favoritePage ? favorites.active.name : undefined"
      >
        <div class="catalog-search-row">
          <button
            type="button"
            class="filter-trigger"
            data-open-filters="catalog"
            :aria-controls="inlineFilters ? 'filter-panel' : 'filter-drawer'"
            :aria-expanded="inlineFilters ? showFilters : drawerOpen"
            @click="
              inlineFilters ? (showFilters = !showFilters) : openDrawer($event)
            "
          >
            <AtlasIcon name="filter" />{{
              inlineFilters ? (showFilters ? "收起筛选" : "展开筛选") : "筛选"
            }}{{
              selected.size + excluded.size
                ? " · " + (selected.size + excluded.size)
                : ""
            }}
          </button>
          <CatalogSearch v-model="query" :index="edit.index" />
        </div>
        <div v-show="inlineFilters && showFilters" ref="editPanelHost"></div>
        <div v-if="chips.length" class="selected-box" aria-label="已选筛选条件">
          <button
            v-for="chip in chips"
            :key="chip.id"
            type="button"
            class="filter-chip"
            :class="{ 'is-excluded': chip.excluded }"
            :aria-label="
              (chip.excluded ? '取消排除：' : '移除筛选：') + chip.name
            "
            @click="
              chip.excluded
                ? excludeFilter(chip.id, false)
                : chooseFilter(chip.id, false)
            "
          >
            <span v-if="chip.excluded" class="chip-prefix">排除</span>
            <span class="chip-name">{{ chip.name }}</span>
            <span aria-hidden="true">×</span>
          </button>
          <button
            type="button"
            class="text-button"
            data-clear-filters
            @click="clearFilters"
          >
            清空
          </button>
        </div>
        <div class="results-toolbar">
          <span
            >{{ totals.songs.toLocaleString("zh-CN") }} 首歌曲 ·
            {{ totals.resources.toLocaleString("zh-CN") }} 个资源</span
          >
          <div class="library-view-tools">
            <button
              v-if="!favoritePage && !edit.active"
              type="button"
              class="empty-toggle"
              data-show-empty
              :aria-pressed="showEmpty"
              title="没有任何资源的歌默认不显示"
              @click="setShowEmpty(!showEmpty)"
            >
              {{ showEmpty ? "隐藏无资源的歌" : "显示无资源的歌" }}
            </button>
            <button
              type="button"
              class="batch-mode-button"
              :class="{ active: batch }"
              :disabled="ordering"
              :aria-pressed="batch"
              @click="selection.toggleBatch"
            >
              {{ batch ? "退出批量" : "批量选择" }}
            </button>
            <button
              type="button"
              data-expand-all
              :disabled="ordering"
              @click="toggleAll"
            >
              {{ allExpanded ? "收起本页资源" : "展开本页资源" }}
            </button>
            <label
              >每页
              <select
                data-page-size
                aria-label="每页曲目数量"
                :value="pageSize"
                @change="setPageSize"
              >
                <option v-for="size in pageSizes" :key="size" :value="size">
                  {{ size }}
                </option>
              </select>
              首</label
            >
          </div>
        </div>
        <EditBatchToolbar
          v-if="batch && edit.active"
          :picks="editPicks"
          :songs="selectedSongs"
          :videos="selectedVideos"
          @all-songs="selection.pickTracks(results)"
          @page-songs="selection.pickTracks(entries)"
          @all-resources="pickEditResources(results)"
          @page-resources="pickEditResources(entries)"
          @clear="selection.clear"
        />
        <BatchToolbar
          v-else-if="batch"
          :songs="selectedSongs"
          :videos="selectedVideos"
          :favorites-page="favoritePage"
          :favorite-busy="favorites.batchBusy || favorites.busy"
          :ktv-disabled="ktv.runningBatch || !batchChoices.length"
          @pick-all="selection.pickTracks(results)"
          @pick-page="selection.pickTracks(entries)"
          @clear="selection.clear"
          @favorite="batchFavorite"
          @queue="queueSelection(false)"
        />
      </div>
      <div
        ref="list"
        class="results-list"
        :aria-busy="loading"
        :data-drop="dropTarget ? '' : undefined"
        :style="dropTarget?.style"
      >
        <p v-if="!entries.length" class="empty-state">
          {{ loading ? "正在载入…" : "没有匹配的歌曲" }}
        </p>
        <TransitionGroup
          :move-class="ordering ? 'favorite-order-move' : 'no-catalog-move'"
        >
          <SongCard
            v-for="entry in entries"
            :key="entry.song.id"
            :entry="entry"
            :editing="edit.active"
            :now="time"
            :expanded="expanded.has(entry.song.id)"
            :favorite="favorites.favoriteIds.has(entry.song.id)"
            :preferred-id="favorites.preferences.get(entry.song.id)"
            :favorite-page="favoritePage"
            :favorite-busy="
              favorites.isFavoriteBusy(entry.song.id) || favorites.busy
            "
            :preference-busy="
              favorites.isPreferenceBusy(entry.song.id) ||
              favorites.preferenceLoading
            "
            :ktv="ktvContext"
            :ordering="ordering"
            :lifted="lifted === entry.song.id"
            :batch="batchContext"
            @toggle="toggle"
            @copy="copy"
            @favorite="changeFavorite"
            @prefer="preferResource"
            @report="reportResource"
            @pick="selection.pick"
            @queue-track="queueTrack"
            @queue-video="queueVideo"
            @unavailable="notify('资源不可用，无法跳转或点歌')"
          >
            <template v-if="ordering && draft" #order>
              <FavoriteOrderControls
                :id="entry.song.id"
                :title="entry.song.title"
                :number="draft.numbers.get(entry.song.id) ?? ''"
                :rank="ranks.get(entry.song.id) ?? 0"
                :length="draft.order.length"
                :disabled="favorites.busy"
                :invalid="Boolean(inputError)"
                @number="
                  (value) =>
                    preserveOrderFocus(() => order.number(entry.song.id, value))
                "
                @move="(rank) => moveByRank(entry.song.id, rank)"
                @drag="(event) => drag.start(event, list, entry.song.id)"
              />
            </template>
          </SongCard>
        </TransitionGroup>
      </div>
      <p
        v-if="hideEmpty && hiddenEmpty && currentPage === pageCount"
        class="hidden-empty"
        data-hidden-empty
      >
        另有 {{ hiddenEmpty.toLocaleString("zh-CN") }} 首还没有资源的歌没有显示
        <button type="button" class="text-button" @click="setShowEmpty(true)">
          显示
        </button>
      </p>
      <AtlasPager
        :page="currentPage"
        :page-count="pageCount"
        @navigate="goToPage"
      />
    </section>
    <FilterDrawer
      ref="drawer"
      :enabled="narrow && active && !edit.active"
      :result-count="totals.songs"
      @expanded="drawerOpen = $event"
      @clear="clearFilters"
    />
  </main>
  <FavoriteDialogs ref="favoriteDialogs" />
</template>

<style scoped>
@layer components {
  .main-grid {
    display: grid;
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
    gap: var(--panel-gap);
    align-items: start;
  }
  .main-grid {
    padding-block: 20px 56px;
  }
  .filter-sidebar {
    position: sticky;
    inset-block-start: calc(var(--topbar-height) + 20px);
    min-inline-size: 0;
  }
  .content {
    min-inline-size: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .catalog-header {
    display: grid;
    gap: 12px;
    padding: 18px 20px 14px;
    border-block-end: 1px solid var(--line);
  }
  .catalog-search-row {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .results-list {
    position: relative;
  }
  .results-list[data-drop]::before {
    content: "";
    position: fixed;
    z-index: 21;
    inset: var(--drop-y) auto auto var(--drop-x);
    inline-size: var(--drop-width);
    block-size: 2px;
    background: var(--accent);
    pointer-events: none;
  }
  .batch-mode-button.active {
    background: var(--accent-soft);
    color: var(--accent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .favorite-order-move {
      transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
  }
  .selected-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
  }
  .filter-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-block-size: 28px;
    max-inline-size: 100%;
    padding: 4px 10px;
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .filter-chip .chip-name {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .filter-chip.is-excluded {
    border-color: var(--field-line);
    background: var(--subtle);
    color: var(--secondary);
  }
  .filter-chip.is-excluded .chip-prefix {
    color: var(--muted);
    font-weight: 400;
  }
  .filter-chip.is-excluded .chip-name {
    text-decoration: line-through;
  }

  :is(.results-toolbar, .library-view-tools) {
    display: flex;
    align-items: center;
    gap: 6px 9px;
    flex-wrap: wrap;
  }
  .hidden-empty {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 4px 8px;
    margin: 0;
    padding: 14px 0 4px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .empty-toggle[aria-pressed="true"] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .results-toolbar {
    justify-content: space-between;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .library-view-tools label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .library-view-tools select {
    inline-size: auto;
    min-block-size: var(--control-height);
    padding-block: 4px;
  }
  .filter-trigger {
    display: none;
  }

  @media (max-width: 960px) {
    .main-grid {
      grid-template-columns: minmax(0, 1fr);
      padding-block: 12px 44px;
    }
    .filter-sidebar {
      display: none;
    }
    .filter-trigger {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-block-size: 40px;
      padding-inline: 14px;
      border-color: var(--field-line);
      font-size: var(--text-body);
      white-space: nowrap;
    }
    .catalog-search-row {
      grid-template-columns: auto minmax(0, 1fr);
    }
    .catalog-header {
      padding: 14px;
    }
  }
}
</style>
