<script setup lang="ts">
import {computed, onMounted, ref, useTemplateRef, watch} from 'vue'
import AppHeader from './components/AppHeader.vue'
import ActionToast from './components/ui/ActionToast.vue'
import CatalogView from './views/CatalogView.vue'
import AccountDialogs from './features/account/AccountDialogs.vue'
import KtvDialogs from './features/ktv/KtvDialogs.vue'
import EditCoordinator from './features/editing/EditCoordinator.vue'
import EditDialogs from './features/editing/EditDialogs.vue'
import BackupDialogs from './features/backup/BackupDialogs.vue'
import SameTitleReview from './features/backup/SameTitleReview.vue'
import {useAccountStore} from './features/account/account-store.ts'
import {useCatalogStore} from './features/catalog/catalog-store.ts'
import {useKtvStore} from './features/ktv/ktv-store.ts'
import {useEditingStore} from './features/editing/editing-store.ts'
import {provideEditingUi} from './features/editing/editing-ui.ts'
import {provideNotice} from './composables/notice.ts'
import {loadRuntimeConfig} from './services/api/runtime-config.ts'
import {writePreference} from './services/storage/preferences.ts'

const catalog = useCatalogStore(), account = useAccountStore(), ktv = useKtvStore()
const edit = useEditingStore()
provideEditingUi()
const {text: notice, notify} = provideNotice()
const accountDialogs = useTemplateRef('accountDialogs'), ktvDialogs = useTemplateRef('ktvDialogs')
const coordinator = useTemplateRef('coordinator'), catalogView = useTemplateRef('catalogView')
const backup = useTemplateRef('backup'), review = useTemplateRef('review')
const view = ref<'library' | 'favorites'>('library')
const skin = ref<'pink' | 'blue'>(document.documentElement.dataset.skin === 'blue' ? 'blue' : 'pink')
const status = computed(() => ({
  loading: '正在载入曲库…',
  local: '本地模式',
  dirty: '本机有未同步修改',
  ready: '',
  error: '曲库加载未完成，请刷新重试',
})[catalog.state])
const pending = computed(() => account.profile && !edit.active ? catalog.pendingReviews : 0)

function setSkin(value: 'pink' | 'blue') {
  skin.value = value
  document.documentElement.dataset.skin = value
  writePreference('nicokara-skin', value)
}

function leaveEditing(next: () => void) {
  if (edit.active || edit.busy) coordinator.value?.exit(next)
  else next()
}
function navigate(next: 'library' | 'favorites') {
  leaveEditing(() => {
    if (next === 'favorites' && !accountDialogs.value?.requireAccount()) return
    view.value = next
  })
}
function toggleEditing() {
  if (edit.active) { coordinator.value?.exit(); return }
  if (!accountDialogs.value?.requireAccount()) return
  view.value = 'library'
  void coordinator.value?.enter()
}
function showBackup() {
  leaveEditing(() => { if (accountDialogs.value?.requireAccount()) backup.value?.show() })
}
function showAccount() {
  if (edit.active && !account.profile) { accountDialogs.value?.showAccount(); return }
  leaveEditing(() => accountDialogs.value?.showAccount())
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
    :editing="edit.active" :edit-busy="edit.busy" @set-skin="setSkin" @navigate="navigate" @account="showAccount"
    @edit="toggleEditing" @backup="showBackup" @ktv="ktvDialogs?.showRoom()" />
  <EditCoordinator ref="coordinator" />
  <div v-if="status" class="atlas-frame catalog-status" role="status">{{ status }}</div>
  <div v-if="pending" class="atlas-frame import-review-notice">
    <span>有 {{ pending }} 首同名歌曲待核对</span>
    <button type="button" data-open-review @click="accountDialogs?.requireAccount() && review?.show()">核对是否合并</button>
  </div>
  <div v-if="ktv.message" class="atlas-frame ktv-status">
    <span role="status">{{ ktv.message }}</span>
    <button v-if="ktv.canRetry" type="button" @click="ktv.retryBatch()">重试失败项</button>
  </div>
  <CatalogView ref="catalogView" :view="view" :loading="catalog.state === 'loading' && !catalog.snapshot.tracks.length"
    @require-account="showAccount" @connect-ktv="after => ktvDialogs?.showRoom(after)" />
  <AccountDialogs ref="accountDialogs" :skin="skin" @set-skin="setSkin" @signed-out="view = 'library'" />
  <KtvDialogs ref="ktvDialogs" />
  <EditDialogs />
  <BackupDialogs ref="backup" @restored="size => catalogView?.resetAfterRestore(size)" />
  <SameTitleReview ref="review" />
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
