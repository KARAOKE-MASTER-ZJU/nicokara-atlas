<script setup lang="ts">
import {computed, onMounted, ref} from 'vue'
import AppHeader from './components/AppHeader.vue'
import CatalogView from './views/CatalogView.vue'
import {useCatalogStore} from './features/catalog/catalog-store.ts'
import {writePreference} from './services/storage/preferences.ts'

const catalog = useCatalogStore()
const skin = ref<'pink' | 'blue'>(document.documentElement.dataset.skin === 'blue' ? 'blue' : 'pink')
const status = computed(() => ({
  loading: '正在载入曲库…',
  local: '本地模式',
  dirty: '本机有未同步修改，预览保留本机曲库',
  ready: '',
  error: '曲库加载未完成，请刷新重试',
})[catalog.state])
const pending = computed(() => catalog.viewer.name ? catalog.pendingReviews : 0)

function setSkin(value: 'pink' | 'blue') {
  skin.value = value
  document.documentElement.dataset.skin = value
  writePreference('nicokara-skin', value)
}

onMounted(() => { void catalog.initialize() })
</script>

<template>
  <AppHeader :skin="skin" :viewer-name="catalog.viewer.name" @set-skin="setSkin" />
  <div v-if="status" class="atlas-frame catalog-status" role="status">{{ status }}</div>
  <div v-if="pending" class="atlas-frame import-review-notice">
    <span>有 {{ pending }} 首同名歌曲待核对</span>
    <button type="button" disabled class="preview-placeholder">核对是否合并</button>
  </div>
  <CatalogView :loading="catalog.state === 'loading' && !catalog.snapshot.tracks.length" />
</template>

<style scoped>
@layer components {
  .catalog-status, .import-review-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding-block: 7px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
}
</style>
