import {defineStore} from 'pinia'
import {computed, ref, shallowRef} from 'vue'
import {emptyCatalog} from '../../domain/catalog/model.ts'
import type {CatalogSnapshot} from '../../domain/catalog/model.ts'
import {indexCatalog} from '../../domain/catalog/index.ts'
import {loadRemoteCatalog} from '../../services/api/catalog-client.ts'
import type {RuntimeConfig} from '../../services/api/runtime-config.ts'
import {loadCatalogSeed} from '../../services/api/catalog-seed.ts'
import {loadCachedCatalog} from '../../services/storage/catalog-cache.ts'

type LoadState = 'loading' | 'local' | 'dirty' | 'ready' | 'error'

export const useCatalogStore = defineStore('catalog', () => {
  const snapshot = shallowRef<CatalogSnapshot>(emptyCatalog)
  const index = computed(() => indexCatalog(snapshot.value))
  const pendingReviews = computed(() => snapshot.value.tracks.filter(song => song.importReview?.status === 'pending').length)
  const state = ref<LoadState>('loading')
  async function initialize(config: RuntimeConfig) {
    const cache = await loadCachedCatalog()
    const remote = config.mode === 'ecs' && !cache?.dirty
      ? loadRemoteCatalog(config).catch(() => null)
      : undefined

    if (cache) snapshot.value = cache.snapshot
    else {
      try { snapshot.value = await loadCatalogSeed() }
      catch { state.value = 'error' }
    }

    if (cache?.dirty) state.value = 'dirty'
    else if (remote) {
      const result = await remote
      if (result) {
        snapshot.value = result
        state.value = 'ready'
      } else state.value = 'error'
    } else if (state.value === 'loading') state.value = 'local'
  }

  return {snapshot, index, pendingReviews, state, initialize}
})
