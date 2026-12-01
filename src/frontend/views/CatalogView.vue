<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref, useTemplateRef} from 'vue'
import SearchField from '../components/ui/SearchField.vue'
import FilterDrawer from '../components/ui/FilterDrawer.vue'
import AtlasIcon from '../components/ui/AtlasIcon.vue'
import AtlasPager from '../components/ui/AtlasPager.vue'
import FilterPanel from '../features/catalog/FilterPanel.vue'
import SongCard from '../features/catalog/SongCard.vue'
import {useCatalogStore} from '../features/catalog/catalog-store.ts'
import {pageSizes, useCatalogBrowse} from '../features/catalog/use-catalog-browse.ts'
import {copyResourceText} from '../services/browser/resource-actions.ts'

defineProps<{loading: boolean}>()
const catalog = useCatalogStore()
const {
  query, tagQuery, selected, dimension, currentGroups, dimensionCounts, chips, totals,
  pageCount, currentPage, pageSize, entries, expanded, allExpanded,
  chooseDimension, chooseTag, clearFilters, resizePage, navigate, toggle, toggleAll,
} = useCatalogBrowse()
const time = Date.now()
const drawer = useTemplateRef('drawer')
const notice = ref('')
let noticeTimer: ReturnType<typeof setTimeout> | undefined
const media = window.matchMedia('(max-width: 960px)')
const narrow = ref(media.matches)
const drawerOpen = ref(false)

function updateViewport(event: MediaQueryListEvent) {
  narrow.value = event.matches
}
onMounted(() => media.addEventListener('change', updateViewport))
onBeforeUnmount(() => {
  media.removeEventListener('change', updateViewport)
  clearTimeout(noticeTimer)
})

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
function showNotice(value: string) {
  clearTimeout(noticeTimer)
  notice.value = value
  noticeTimer = setTimeout(() => { notice.value = '' }, 2400)
}
async function copy(value: string, complete: boolean) {
  const success = await copyResourceText(value)
  showNotice(success ? (complete ? '已复制完整视频分享文本' : '已复制链接') : '复制失败，请手动复制')
}
</script>

<template>
  <main class="main-grid atlas-frame" aria-label="曲库">
    <div class="filter-sidebar">
      <Teleport v-if="drawer?.panelHost" :to="drawer.panelHost" :disabled="!narrow">
        <FilterPanel v-model="tagQuery" :dimension="dimension" :counts="dimensionCounts" :groups="currentGroups"
          :selected="selected" :in-drawer="narrow" @dimension="chooseDimension" @toggle="chooseTag" @clear="clearFilters" />
      </Teleport>
    </div>
    <section class="content" aria-label="曲目目录">
      <div class="catalog-header">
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
            <button type="button" class="preview-placeholder" disabled>批量选择</button>
            <button type="button" data-expand-all @click="toggleAll">{{ allExpanded ? '收起本页资源' : '展开本页资源' }}</button>
            <label>每页 <select data-page-size aria-label="每页曲目数量" :value="pageSize" @change="setPageSize">
              <option v-for="size in pageSizes" :key="size" :value="size">{{ size }}</option>
            </select> 首</label>
          </div>
        </div>
      </div>
      <div class="results-list" :aria-busy="loading">
        <p v-if="!entries.length" class="empty-state">{{ loading ? '正在载入…' : '没有匹配的歌曲' }}</p>
        <SongCard v-for="entry in entries" :key="entry.song.id" :entry="entry" :tags="catalog.index.tags"
          :now="time" :expanded="expanded.has(entry.song.id)" :favorite="catalog.viewer.favoriteIds.has(entry.song.id)"
          :preferred-id="catalog.viewer.resourcePreferences.get(entry.song.id)" @toggle="toggle" @copy="copy"
          @unavailable="showNotice('资源不可用，无法跳转或点歌')" />
      </div>
      <AtlasPager :page="currentPage" :page-count="pageCount" @navigate="goToPage" />
    </section>
    <FilterDrawer ref="drawer" :enabled="narrow" :result-count="totals.songs" @expanded="drawerOpen = $event" @clear="clearFilters" />
    <div v-if="notice" class="copy-notice" role="status">{{ notice }}</div>
  </main>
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
  .copy-notice {
    position: fixed;
    z-index: 40;
    inset: auto auto max(14px, env(safe-area-inset-bottom)) 50%;
    transform: translateX(-50%);
    inline-size: max-content;
    max-inline-size: calc(100% - 24px);
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    padding: 8px 12px;
    background: var(--surface);
    box-shadow: var(--shadow);
    overflow-wrap: anywhere;
  }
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
