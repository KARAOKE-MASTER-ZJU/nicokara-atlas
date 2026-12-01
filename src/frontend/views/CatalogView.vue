<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch} from 'vue'
import SearchField from '../components/ui/SearchField.vue'
import FilterDrawer from '../components/ui/FilterDrawer.vue'
import AtlasIcon from '../components/ui/AtlasIcon.vue'
import AtlasPager from '../components/ui/AtlasPager.vue'
import FilterPanel from '../features/catalog/FilterPanel.vue'
import SongCard from '../features/catalog/SongCard.vue'
import BatchToolbar from '../features/catalog/BatchToolbar.vue'
import FavoriteCollectionsBar from '../features/favorites/FavoriteCollectionsBar.vue'
import FavoriteDialogs from '../features/favorites/FavoriteDialogs.vue'
import FavoriteOrderControls from '../features/favorites/FavoriteOrderControls.vue'
import {useFavoriteDrag} from '../features/favorites/use-favorite-drag.ts'
import {useFavoriteOrder} from '../features/favorites/use-favorite-order.ts'
import {useCatalogSelection} from '../features/catalog/use-catalog-selection.ts'
import {useAccountStore} from '../features/account/account-store.ts'
import {useCatalogStore} from '../features/catalog/catalog-store.ts'
import {useFavoritesStore} from '../features/favorites/favorites-store.ts'
import {useKtvStore} from '../features/ktv/ktv-store.ts'
import {pageSizes, useCatalogBrowse} from '../features/catalog/use-catalog-browse.ts'
import {useNotice} from '../composables/notice.ts'
import {groupFavoriteItems, projectFavorites} from '../domain/favorites/order.ts'
import {searchCatalog} from '../domain/catalog/search.ts'
import {sortedResources} from '../domain/catalog/resources.ts'
import {pickKey} from '../domain/catalog/selection.ts'
import type {CatalogPick} from '../domain/catalog/selection.ts'
import {buildKtvChoices} from '../domain/ktv/requests.ts'
import {copyResourceText} from '../services/browser/resource-actions.ts'
import {errorMessage} from '../services/api/http.ts'

const props = defineProps<{loading: boolean; view: 'library' | 'favorites'}>()
const emit = defineEmits<{requireAccount: []; connectKtv: [after: () => void]}>()
const account = useAccountStore(), favorites = useFavoritesStore(), catalog = useCatalogStore(), ktv = useKtvStore()
const notify = useNotice()
const order = useFavoriteOrder()
const drag = useFavoriteDrag(order.move)
const {draft, inputError, saveError} = order
const {lifted, target: dropTarget} = drag
const favoritePage = computed(() => props.view === 'favorites')
const groups = computed(() => groupFavoriteItems(favorites.active.itemIds, catalog.index.songIdByItem))
const confirmedOrder = computed(() => [...groups.value.keys()])
const ordering = computed(() => favoritePage.value && Boolean(draft.value))
const ranks = computed(() => new Map(draft.value?.order.map((id, index) => [id, index])))
const {
  query, tagQuery, selected, dimension, currentGroups, dimensionCounts, chips, totals,
  pageCount, currentPage, pageSize, entries, expanded, allExpanded, results,
  chooseDimension, chooseTag, clearFilters, resizePage, navigate, toggle, toggleAll,
} = useCatalogBrowse(results => favoritePage.value
  ? projectFavorites(results, favorites.activeIds, draft.value?.order ?? confirmedOrder.value)
  : results)
const selection = useCatalogSelection(results)
const {batch, picks, songs: selectedSongs, videos: selectedVideos} = selection
const time = Date.now()
const batchChoices = computed(() => batch.value
  ? buildKtvChoices(results.value, [...picks.value.values()], favorites.preferences, time, ktv.rejected) : [])
const positions = computed(() => new Map(batchChoices.value.flatMap((choice, i) => choice.picks.map(pick => [pickKey(pick), i + 1] as const))))
const batchContext = computed(() => batch.value ? {picks: picks.value, positions: positions.value} : undefined)
const ktvContext = computed(() => ktv.room?.username ? {activeId: ktv.activeVideo, rejected: ktv.rejected} : undefined)
const drawer = useTemplateRef('drawer'), dialogs = useTemplateRef('favoriteDialogs'), list = useTemplateRef('list')
const media = window.matchMedia('(max-width: 960px)')
const narrow = ref(media.matches)
const drawerOpen = ref(false)

function updateViewport(event: MediaQueryListEvent) { narrow.value = event.matches }
onMounted(() => media.addEventListener('change', updateViewport))
onBeforeUnmount(() => media.removeEventListener('change', updateViewport))
watch(() => props.view, () => { drag.cancel(); selection.leave() })
watch(() => favorites.active.id, () => { if (draft.value) cancelOrder() })
watch(() => account.epoch, () => { cancelOrder(); selection.leave() })
watch(() => ktv.completedPicks, selection.clearCompleted)
watch(() => favorites.loadError, message => { if (message) notify(message) })

function openDrawer(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLElement) void drawer.value?.open(event.currentTarget)
}
function setPageSize(event: Event) {
  if (event.currentTarget instanceof HTMLSelectElement) resizePage(Number(event.currentTarget.value))
}
function goToPage(value: number) {
  navigate(value)
  window.scrollTo({top: 0})
}
async function copy(value: string, complete: boolean) {
  const success = await copyResourceText(value)
  notify(success ? (complete ? '已复制完整视频分享文本' : '已复制链接') : '复制失败，请手动复制')
}

function requireAccount() {
  if (account.profile && !account.profile.mustChangePassword) return true
  emit('requireAccount')
  return false
}

async function changeFavorite(id: string) {
  if (!requireAccount()) return
  if (favoritePage.value) { void dialogs.value?.showPicker([id]); return }
  try { await favorites.toggleFavorite(id) }
  catch (error) { notify('收藏同步失败：' + errorMessage(error)) }
}

async function batchFavorite() {
  if (!requireAccount()) return
  const ids = [...picks.value.values()].map(item => item.id)
  if (favoritePage.value) { void dialogs.value?.showPicker(ids); return }
  if (ids.every(id => favorites.favoriteIds.has(id))) { notify('所选内容已在收藏中'); return }
  try { if (await favorites.setFavorites(ids, true)) notify('已添加收藏') }
  catch (error) { notify('批量收藏同步失败：' + errorMessage(error)) }
}

function pickCatalogItem(item: CatalogPick, checked: boolean) {
  selection.pick(item, checked)
  if (!checked && item.kind === 'track') {
    selection.clearCompleted([...picks.value.values()].filter(pick =>
      pick.kind === 'video' && catalog.index.songIdByItem.get(pick.id) === item.id))
  }
}

async function preferResource(track: string, resource: string) {
  if (!requireAccount()) return
  try {
    const value = await favorites.togglePreference(track, resource)
    if (value !== undefined) notify(value ? '已设为偏好资源' : '已取消偏好资源')
  } catch (error) { notify(errorMessage(error)) }
}

function selectCollection(id: string) {
  if (ordering.value || favorites.active.id === id) return
  favorites.select(id)
  navigate(1)
  selection.leave()
}

function startOrder() {
  if (groups.value.size < 2 || favorites.busy) return
  order.start(favorites.active, groups.value, expanded.value)
  selection.leave()
  expanded.value = new Set()
}
function cancelOrder() {
  drag.cancel()
  const previous = order.cancel()
  if (previous) expanded.value = new Set(previous)
}
async function saveOrder() {
  const previous = await order.save(favorites.reorder)
  if (!previous) return
  expanded.value = new Set(previous)
  navigate(1)
  notify('合集顺序已保存')
}
function preserveOrderFocus(change: () => void) {
  const control = document.activeElement
  const editor = control instanceof HTMLInputElement ? control : undefined
  const range = editor ? [editor.selectionStart, editor.selectionEnd] as const : undefined
  change()
  if (!(control instanceof HTMLElement) || !list.value?.contains(control)) return
  const row = control.closest<HTMLElement>('[data-track-id]')
  void nextTick(() => {
    const focus = control instanceof HTMLButtonElement && control.disabled
      ? row?.querySelector<HTMLElement>('.favorite-order-handle') : control
    if (!focus?.isConnected || focus === document.activeElement) return
    focus.focus({preventScroll: true})
    if (editor && range && range[0] !== null && range[1] !== null) editor.setSelectionRange(range[0], range[1])
  })
}
function moveByRank(id: string, rank: number) {
  const target = draft.value?.order[rank]
  if (!target) return
  preserveOrderFocus(() => order.move(id, target, rank > (ranks.value.get(id) ?? 0)))
}

function queueTrack(id: string) {
  const song = catalog.index.snapshot.tracks.find(item => item.id === id)
  if (!song) return
  const resources = (catalog.index.versionsBySong.get(id) ?? []).flatMap(version => catalog.index.resourcesByVersion.get(version.id) ?? [])
  void ktv.addTrack(id, song.title, sortedResources(resources, time), favorites.preferences.get(id))
}
function queueVideo(id: string) {
  const video = catalog.index.snapshot.videos.find(item => item.id === id)
  if (!video) return
  const song = catalog.index.snapshot.tracks.find(item => item.id === catalog.index.songIdByItem.get(id))
  void ktv.addVideo({video, trackTitle: song?.title ?? ''})
}
function queueSelection(all: boolean) {
  const choices = all
    ? buildKtvChoices(projectFavorites(searchCatalog(catalog.index, '', []), favorites.activeIds, confirmedOrder.value),
      null, favorites.preferences, time, ktv.rejected).map(choice => ({...choice, picks: []}))
    : batchChoices.value
  const start = () => { void ktv.queueBatch(choices) }
  if (ktv.room?.username) start()
  else if (choices.length) emit('connectKtv', start)
  else notify('所选内容没有可点歌的 B 站资源')
}
</script>

<template>
  <main class="main-grid atlas-frame" :aria-label="favoritePage ? '收藏' : '曲库'">
    <div class="filter-sidebar">
      <Teleport v-if="drawer?.panelHost" :to="drawer.panelHost" :disabled="!narrow">
        <FilterPanel v-model="tagQuery" :dimension="dimension" :counts="dimensionCounts" :groups="currentGroups"
          :selected="selected" :in-drawer="narrow" @dimension="chooseDimension" @toggle="chooseTag" @clear="clearFilters" />
      </Teleport>
    </div>
    <section class="content" aria-label="曲目目录">
      <FavoriteCollectionsBar v-if="favoritePage" :collections="favorites.collections" :active="favorites.active.id"
        :sorting="ordering" :sort-disabled="favorites.busy || groups.size < 2" :save-disabled="favorites.busy || Boolean(inputError)"
        :busy="favorites.busy" :queue-disabled="ktv.runningBatch || !favorites.active.itemIds.length" :issue="inputError || saveError"
        @choose="selectCollection" @create="dialogs?.showCreate()" @start-order="startOrder" @save-order="saveOrder"
        @cancel-order="cancelOrder" @queue="queueSelection(true)" />
      <div class="catalog-header" :id="favoritePage ? 'favorite-catalog-panel' : undefined"
        :role="favoritePage ? 'tabpanel' : undefined" :aria-label="favoritePage ? favorites.active.name : undefined">
        <div class="catalog-search-row">
          <button type="button" class="filter-trigger" data-open-filters="catalog" aria-controls="filter-drawer"
            :aria-expanded="drawerOpen" @click="openDrawer"><AtlasIcon name="filter" />筛选{{ selected.size ? ' · ' + selected.size : '' }}</button>
          <SearchField v-model="query" label="搜索歌曲或资源" input-id="search" variant="catalog" />
        </div>
        <div v-if="chips.length" class="selected-box" aria-label="已选筛选条件">
          <button v-for="chip in chips" :key="chip.id" type="button" class="filter-chip"
            :aria-label="'移除筛选：' + chip.name" @click="chooseTag(chip.id, false)">{{ chip.name }} <span aria-hidden="true">×</span></button>
          <button type="button" class="text-button" data-clear-filters @click="clearFilters">清空</button>
        </div>
        <div class="results-toolbar">
          <span>{{ totals.songs.toLocaleString('zh-CN') }} 首歌曲 · {{ totals.resources.toLocaleString('zh-CN') }} 个资源</span>
          <div class="library-view-tools">
            <button type="button" class="batch-mode-button" :class="{active: batch}" :disabled="ordering" :aria-pressed="batch"
              @click="selection.toggleBatch">{{ batch ? '退出批量' : '批量选择' }}</button>
            <button type="button" data-expand-all :disabled="ordering" @click="toggleAll">{{ allExpanded ? '收起本页资源' : '展开本页资源' }}</button>
            <label>每页 <select data-page-size aria-label="每页曲目数量" :value="pageSize" @change="setPageSize">
              <option v-for="size in pageSizes" :key="size" :value="size">{{ size }}</option>
            </select> 首</label>
          </div>
        </div>
        <BatchToolbar v-if="batch" :songs="selectedSongs" :videos="selectedVideos" :favorites-page="favoritePage"
          :favorite-busy="favorites.busy" :ktv-disabled="ktv.runningBatch || !batchChoices.length"
          @pick-all="selection.pickTracks(results)" @pick-page="selection.pickTracks(entries)"
          @clear="selection.clear" @favorite="batchFavorite" @queue="queueSelection(false)" />
      </div>
      <div ref="list" class="results-list" :aria-busy="loading" :data-drop="dropTarget ? '' : undefined" :style="dropTarget?.style">
        <p v-if="!entries.length" class="empty-state">{{ loading ? '正在载入…' : '没有匹配的歌曲' }}</p>
        <TransitionGroup :move-class="ordering ? 'favorite-order-move' : 'no-catalog-move'">
          <SongCard v-for="entry in entries" :key="entry.song.id" :entry="entry" :tags="catalog.index.tags"
            :now="time" :expanded="expanded.has(entry.song.id)" :favorite="favorites.favoriteIds.has(entry.song.id)"
            :preferred-id="favorites.preferences.get(entry.song.id)" :favorite-page="favoritePage" :favorite-busy="favorites.busy"
            :preference-busy="favorites.preferenceBusy || favorites.preferenceLoading" :ktv="ktvContext"
            :ordering="ordering" :lifted="lifted === entry.song.id" :batch="batchContext"
            @toggle="toggle" @copy="copy" @favorite="changeFavorite" @prefer="preferResource"
            @pick="pickCatalogItem" @queue-track="queueTrack" @queue-video="queueVideo"
            @unavailable="notify('资源不可用，无法跳转或点歌')">
            <template v-if="ordering && draft" #order>
              <FavoriteOrderControls :id="entry.song.id" :title="entry.song.title" :number="draft.numbers.get(entry.song.id) ?? ''"
                :rank="ranks.get(entry.song.id) ?? 0" :length="draft.order.length" :disabled="favorites.busy" :invalid="Boolean(inputError)"
                @number="value => preserveOrderFocus(() => order.number(entry.song.id, value))"
                @move="rank => moveByRank(entry.song.id, rank)" @drag="event => drag.start(event, list, entry.song.id)" />
            </template>
          </SongCard>
        </TransitionGroup>
      </div>
      <AtlasPager :page="currentPage" :page-count="pageCount" @navigate="goToPage" />
    </section>
    <FilterDrawer ref="drawer" :enabled="narrow" :result-count="totals.songs" @expanded="drawerOpen = $event" @clear="clearFilters" />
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
  .main-grid { padding-block: 20px 56px; }
  .filter-sidebar { position: sticky; inset-block-start: calc(var(--topbar-height) + 20px); min-inline-size: 0; }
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
  .catalog-search-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .results-list { position: relative; }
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
  .batch-mode-button.active { background: var(--accent-soft); color: var(--accent); }
  @media (prefers-reduced-motion: no-preference) {
    .favorite-order-move { transition: transform 180ms cubic-bezier(.2,.8,.2,1); }
  }
  .selected-box { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-inline-size: 0; }
  .filter-chip {
    min-block-size: 28px;
    max-inline-size: 100%;
    padding: 4px 10px;
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }

  :is(.results-toolbar, .library-view-tools) {
    display: flex;
    align-items: center;
    gap: 6px 9px;
    flex-wrap: wrap;
  }
  .results-toolbar { justify-content: space-between; color: var(--secondary); font-size: var(--text-small); }
  .library-view-tools label { display: inline-flex; align-items: center; gap: 4px; }
  .library-view-tools select { inline-size: auto; min-block-size: var(--control-height); padding-block: 4px; }
  .filter-trigger { display: none; }

  @media (max-width: 960px) {
    .main-grid { grid-template-columns: minmax(0, 1fr); padding-block: 12px 44px; }
    .filter-sidebar { display: none; }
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
    .catalog-search-row { grid-template-columns: auto minmax(0, 1fr); }
    .catalog-header { padding: 14px; }
  }
}
</style>
