<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import AppHeader from "./components/AppHeader.vue";
import ActionToast from "./components/ui/ActionToast.vue";
import CatalogView from "./views/CatalogView.vue";
import {
  readTaskLocation,
  writeTaskLocation,
} from "./features/tasks/task-history.ts";
import type { TaskSection } from "./features/tasks/task-history.ts";
import TasksView from "./views/TasksView.vue";
import AccountDialogs from "./features/account/AccountDialogs.vue";
import KtvDialogs from "./features/ktv/KtvDialogs.vue";
import EditCoordinator from "./features/editing/EditCoordinator.vue";
import EditDialogs from "./features/editing/EditDialogs.vue";
import BackupDialogs from "./features/backup/BackupDialogs.vue";
import SameTitleReview from "./features/backup/SameTitleReview.vue";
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
const coordinator = useTemplateRef("coordinator"),
  catalogView = useTemplateRef("catalogView");
const backup = useTemplateRef("backup"),
  review = useTemplateRef("review");
const conflict = useTemplateRef("conflict");
const view = ref<"library" | "favorites" | "tasks">("library");
const catalogTab = ref<"library" | "favorites">("library");
const visitedTasks = ref(false);
const skin = ref<"pink" | "blue">(
  document.documentElement.dataset.skin === "blue" ? "blue" : "pink",
);
const pending = computed(() =>
  account.profile && !edit.active ? catalog.pendingReviews : 0,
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
const taskSection = ref<TaskSection>("resources");

function selectSection(section: TaskSection) {
  const owner = account.profile?.username;
  if (!owner || section === taskSection.value) return;
  writeTaskLocation({ owner, section }, true);
  taskSection.value = section;
}

function restoreNavigation() {
  const location = readTaskLocation(account.profile?.username);
  if (
    location &&
    !account.profile?.mustChangePassword &&
    !edit.active &&
    !edit.busy
  ) {
    taskSection.value = location.section;
    visitedTasks.value = true;
    view.value = "tasks";
  } else if (view.value === "tasks") {
    view.value = catalogTab.value;
  }
}

function navigate(next: "library" | "favorites" | "tasks") {
  leaveEditing(() => {
    if (next !== "library" && !accountDialogs.value?.requireAccount()) return;
    if (next === view.value) return;
    if (next === "tasks" && account.profile) {
      visitedTasks.value = true;
      writeTaskLocation(
        { owner: account.profile.username, section: taskSection.value },
        true,
      );
    } else if (next !== "tasks") {
      if (view.value === "tasks") writeTaskLocation(null);
      catalogTab.value = next;
    }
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
  if (view.value === "tasks") writeTaskLocation(null);
  view.value = catalogTab.value = "library";
  void coordinator.value?.enter();
}
function showBackup() {
  leaveEditing(() => {
    if (accountDialogs.value?.requireAccount() && catalogReady())
      backup.value?.show();
  });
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
    if (!value || value.mustChangePassword) {
      if (view.value === "tasks") writeTaskLocation(null);
      taskSection.value = "resources";
      view.value = catalogTab.value = "library";
    }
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
  window.addEventListener("popstate", restoreNavigation);
  void account.initialize(enabled).then(restoreNavigation);
  void catalog.initialize();
});
onBeforeUnmount(() =>
  window.removeEventListener("popstate", restoreNavigation),
);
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
    @backup="showBackup"
    @ktv="ktvDialogs?.showRoom()"
  />
  <EditCoordinator ref="coordinator" />
  <div v-if="pending" class="atlas-frame import-review-notice">
    <span>有 {{ pending }} 首同名歌曲待核对</span>
    <button
      type="button"
      data-open-review
      @click="accountDialogs?.requireAccount() && review?.show()"
    >
      核对是否合并
    </button>
  </div>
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
    ref="catalogView"
    :active="view !== 'tasks'"
    :view="catalogTab"
    :loading="catalog.state === 'loading' && !catalog.snapshot.tracks.length"
    @require-account="showAccount"
    @connect-ktv="(after) => ktvDialogs?.showRoom(after)"
  />
  <TasksView
    v-if="visitedTasks"
    v-show="view === 'tasks'"
    :key="account.epoch"
    :active="view === 'tasks'"
    :current="taskSection"
    @select="selectSection"
    @review="review?.show()"
    @library-changed="sync.retry()"
  />
  <AccountDialogs
    ref="accountDialogs"
    :skin="skin"
    @set-skin="setSkin"
    @signed-out="view = 'library'"
  />
  <KtvDialogs ref="ktvDialogs" />
  <EditDialogs />
  <BackupDialogs
    ref="backup"
    @restored="(size) => catalogView?.resetAfterRestore(size)"
  />
  <SameTitleReview ref="review" />
  <ConflictDialog
    ref="conflict"
    :inspect="sync.inspect"
    :resolve="sync.resolve"
  />
  <ActionToast :text="notice" />
</template>

<style scoped>
@layer components {
  .import-review-notice,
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
