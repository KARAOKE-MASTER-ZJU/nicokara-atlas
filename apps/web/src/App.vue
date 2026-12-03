<script setup lang="ts">
import { onMounted, ref, useTemplateRef, watch } from "vue";
import AppHeader from "./components/AppHeader.vue";
import ActionToast from "./components/ui/ActionToast.vue";
import CatalogView from "./views/CatalogView.vue";
import AccountDialogs from "./features/account/AccountDialogs.vue";
import KtvDialogs from "./features/ktv/KtvDialogs.vue";
import EditCoordinator from "./features/editing/EditCoordinator.vue";
import EditDialogs from "./features/editing/EditDialogs.vue";
import ConflictDialog from "./features/sync/ConflictDialog.vue";
import SyncStatusBar from "./features/sync/SyncStatusBar.vue";
import { useAccountStore } from "./features/account/account-store.ts";
import { useCatalogStore } from "./features/catalog/catalog-store.ts";
import { useKtvStore } from "./features/ktv/ktv-store.ts";
import { useEditingStore } from "./features/editing/editing-store.ts";
import { provideEditingUi } from "./features/editing/editing-ui.ts";
import { useLibrarySync } from "./features/sync/use-library-sync.ts";
import { provideNotice } from "./composables/notice.ts";
import { loadRuntimeConfig } from "./services/api/runtime-config.ts";
import { writePreference } from "./services/storage/preferences.ts";

const catalog = useCatalogStore(),
  account = useAccountStore(),
  ktv = useKtvStore();
const edit = useEditingStore();
provideEditingUi();
const { text: notice, notify } = provideNotice();
const sync = useLibrarySync();
const { state: syncState } = sync;
const accountDialogs = useTemplateRef("accountDialogs"),
  ktvDialogs = useTemplateRef("ktvDialogs");
const coordinator = useTemplateRef("coordinator");
const conflict = useTemplateRef("conflict");
const view = ref<"library" | "favorites">("library");
const skin = ref<"pink" | "blue">(
  document.documentElement.dataset.skin === "blue" ? "blue" : "pink",
);

function setSkin(value: "pink" | "blue") {
  skin.value = value;
  document.documentElement.dataset.skin = value;
  writePreference("nicokara-skin", value);
}

function leaveEditing(next: () => void) {
  if (edit.active || edit.busy) coordinator.value?.exit(next);
  else next();
}
function navigate(next: "library" | "favorites") {
  leaveEditing(() => {
    if (next !== "library" && !accountDialogs.value?.requireAccount()) return;
    view.value = next;
  });
}
function toggleEditing() {
  if (edit.active) {
    coordinator.value?.exit();
    return;
  }
  if (!accountDialogs.value?.requireAccount()) return;
  if (!catalogReady()) return;
  view.value = "library";
  void coordinator.value?.enter();
}
function catalogReady() {
  if (
    catalog.state === "loading" ||
    (sync.configured.value &&
      syncState.value.status === "connecting" &&
      !catalog.readCommitted().cache.document)
  ) {
    notify("请等待曲库载入完成");
    return false;
  }
  return true;
}
function showAccount() {
  if (edit.active && !account.profile) {
    accountDialogs.value?.showAccount();
    return;
  }
  leaveEditing(() => accountDialogs.value?.showAccount());
}

watch(
  () => account.profile,
  (value) => {
    if (!value || value.mustChangePassword) view.value = "library";
  },
);
watch(
  () => account.restoreError,
  (value) => {
    if (value) notify(value);
  },
);

onMounted(async () => {
  const config = await loadRuntimeConfig();
  const enabled = config.mode === "ecs";
  sync.configured.value = enabled;
  ktv.initialize(
    enabled,
    (code) => ktvDialogs.value?.askToSkip(code) ?? Promise.resolve(false),
    notify,
  );
  void account.initialize(enabled);
  void catalog.initialize();
});
</script>

<template>
  <AppHeader
    :skin="skin"
    :viewer-name="account.profile?.username ?? ''"
    :view="view"
    :room="ktv.room?.roomId"
    :editing="edit.active"
    :edit-busy="edit.busy"
    @set-skin="setSkin"
    @navigate="navigate"
    @account="showAccount"
    @edit="toggleEditing"
    @ktv="ktvDialogs?.showRoom()"
  />
  <EditCoordinator ref="coordinator" />
  <SyncStatusBar
    :state="syncState"
    @retry="sync.retry"
    @conflict="conflict?.show()"
  />
  <div v-if="ktv.message" class="atlas-frame ktv-status">
    <span role="status">{{ ktv.message }}</span>
    <button v-if="ktv.canRetry" type="button" @click="ktv.retryBatch()">
      重试失败项
    </button>
  </div>
  <CatalogView
    :active="true"
    :view="view"
    :loading="catalog.state === 'loading' && !catalog.snapshot.tracks.length"
    @require-account="showAccount"
    @connect-ktv="(after) => ktvDialogs?.showRoom(after)"
  />
  <AccountDialogs
    ref="accountDialogs"
    :skin="skin"
    @set-skin="setSkin"
    @signed-out="view = 'library'"
  />
  <KtvDialogs ref="ktvDialogs" />
  <EditDialogs />
  <ConflictDialog
    ref="conflict"
    :inspect="sync.inspect"
    :resolve="sync.resolve"
  />
  <ActionToast :text="notice" />
</template>

<style scoped>
@layer components {
  .ktv-status {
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
