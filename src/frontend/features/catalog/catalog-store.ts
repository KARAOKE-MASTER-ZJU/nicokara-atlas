import {defineStore} from 'pinia'
import {computed, ref, shallowRef} from 'vue'
import {emptyCatalog} from '../../domain/catalog/model.ts'
import type {CatalogSnapshot} from '../../domain/catalog/model.ts'
import {indexCatalog} from '../../domain/catalog/index.ts'
import {catalogForReading} from '../../domain/catalog/snapshot.ts'
import type {OwnedFavorites} from '../../domain/library/document.ts'
import {loadRemoteCatalog} from '../../services/api/catalog-client.ts'
import type {RuntimeConfig} from '../../services/api/runtime-config.ts'
import {loadCatalogSeed} from '../../services/api/catalog-seed.ts'
import {loadCachedCatalog, saveCachedCatalog} from '../../services/storage/catalog-cache.ts'
import type {CatalogCache} from '../../services/storage/catalog-cache.ts'

type LoadState = 'loading' | 'local' | 'dirty' | 'ready' | 'error'

export const useCatalogStore = defineStore('catalog', () => {
  const saved = shallowRef<CatalogSnapshot>(emptyCatalog)
  const snapshot = computed(() => catalogForReading(saved.value))
  const index = computed(() => indexCatalog(snapshot.value))
  const pendingReviews = computed(() => saved.value.tracks.filter(song => song.importReview?.status === 'pending').length)
  const state = ref<LoadState>('loading')
  const storageError = ref('')
  let cache: CatalogCache = {stored: null, document: null, baseline: null, version: null, dirty: false}
  let version: string | null = null
  let readable = false

  async function initialize(config: RuntimeConfig) {
    try {
      cache = await loadCachedCatalog()
      version = cache.version
      readable = true
    } catch (error) {
      storageError.value = error instanceof Error ? error.message : '无法读取本机曲库'
    }
    if (cache.document) saved.value = cache.document
    else {
      try { saved.value = await loadCatalogSeed() }
      catch { state.value = 'error' }
    }
    if (cache.dirty) { state.value = 'dirty'; return }
    if (config.mode === 'ecs') {
      try {
        const remote = await loadRemoteCatalog(config)
        saved.value = remote.document
        version = remote.version
        state.value = 'ready'
      } catch { state.value = 'error' }
    } else if (state.value === 'loading') state.value = 'local'
  }

  async function saveLocal(next: CatalogSnapshot, favorites?: OwnedFavorites) {
    if (!readable) throw new Error(storageError.value || '本机曲库存储尚未就绪')
    if (state.value === 'loading') throw new Error('请等待曲库载入完成')
    const result = await saveCachedCatalog({
      next, previous: saved.value, expected: cache, version, favorites,
    })
    if (!result.document) return
    cache = result
    saved.value = result.document
    state.value = 'dirty'
  }

  return {saved, snapshot, index, pendingReviews, state, storageError, initialize, saveLocal}
})
