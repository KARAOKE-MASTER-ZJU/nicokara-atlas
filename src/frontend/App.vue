<script setup lang="ts">
import {computed, onMounted, ref, useTemplateRef, watch} from 'vue'
import AppHeader from './components/AppHeader.vue'
import ActionToast from './components/ui/ActionToast.vue'
import CatalogView from './views/CatalogView.vue'
import AccountDialogs from './features/account/AccountDialogs.vue'
import KtvDialogs from './features/ktv/KtvDialogs.vue'
import {useAccountStore} from './features/account/account-store.ts'
import {useCatalogStore} from './features/catalog/catalog-store.ts'
import {useKtvStore} from './features/ktv/ktv-store.ts'
import {provideNotice} from './composables/notice.ts'
import {loadRuntimeConfig} from './services/api/runtime-config.ts'
import {writePreference} from './services/storage/preferences.ts'

const catalog = useCatalogStore(), account = useAccountStore(), ktv = useKtvStore()
const {text: notice, notify} = provideNotice()
const accountDialogs = useTemplateRef('accountDialogs'), ktvDialogs = useTemplateRef('ktvDialogs')
const view = ref<'library' | 'favorites'>('library')
const skin = ref<'pink' | 'blue'>(document.documentElement.dataset.skin === 'blue' ? 'blue' : 'pink')
const status = computed(() => ({
  loading: '正在载入曲库…',
  local: '本地模式',
  dirty: '本机有未同步修改，预览保留本机曲库',
  ready: '',
  error: '曲库加载未完成，请刷新重试',
})[catalog.state])
const pending = computed(() => account.profile ? catalog.pendingReviews : 0)

function setSkin(value: 'pink' | 'blue') {
  skin.value = value
  document.documentElement.dataset.skin = value
  writePreference('nicokara-skin', value)
}

function navigate(next: 'library' | 'favorites') {
  if (next === 'favorites' && !accountDialogs.value?.requireAccount()) return
  view.value = next
}

watch(() => account.profile, value => {
  if (!value || value.mustChangePassword) view.value = 'library'
})
watch(() => account.restoreError, value => { if (value) notify(value) })

onMounted(async () => {
  const config = await loadRuntimeConfig()
  const enabled = config.mode === 'ecs'
  ktv.initialize(enabled, code => ktvDialogs.value?.askToSkip(code) ?? Promise.resolve(false), notify)
  void account.initialize(enabled)
  void catalog.initialize(config).catch(() => { catalog.state = 'error' })
})
</script>

<template>
  <AppHeader :skin="skin" :viewer-name="account.profile?.username ?? ''" :view="view" :room="ktv.room?.roomId"
    @set-skin="setSkin" @navigate="navigate" @account="accountDialogs?.showAccount()" @ktv="ktvDialogs?.showRoom()" />
  <div v-if="status" class="atlas-frame catalog-status" role="status">{{ status }}</div>
  <div v-if="pending" class="atlas-frame import-review-notice">
    <span>有 {{ pending }} 首同名歌曲待核对</span>
    <button type="button" disabled class="preview-placeholder">核对是否合并</button>
  </div>
  <div v-if="ktv.message" class="atlas-frame ktv-status">
    <span role="status">{{ ktv.message }}</span>
    <button v-if="ktv.canRetry" type="button" @click="ktv.retryBatch()">重试失败项</button>
  </div>
  <CatalogView :view="view" :loading="catalog.state === 'loading' && !catalog.snapshot.tracks.length"
    @require-account="accountDialogs?.showAccount()" @connect-ktv="after => ktvDialogs?.showRoom(after)" />
  <AccountDialogs ref="accountDialogs" :skin="skin" @set-skin="setSkin" @signed-out="view = 'library'" />
  <KtvDialogs ref="ktvDialogs" />
  <ActionToast :text="notice" />
</template>

<style scoped>
@layer components {
  .catalog-status, .import-review-notice, .ktv-status {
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
