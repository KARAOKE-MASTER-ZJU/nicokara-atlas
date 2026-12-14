<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import {
  pageAt,
  pagePath,
  type PageRoute,
  type View,
} from "./domain/page-url.ts";
import type { ReviewTab } from "./domain/review/queue.ts";
import AppHeader from "./components/AppHeader.vue";
import ActionToast from "./components/ui/ActionToast.vue";
import CatalogView from "./views/CatalogView.vue";
import ReviewView from "./views/ReviewView.vue";
import SubscriptionsView from "./views/SubscriptionsView.vue";
import StatusView from "./views/StatusView.vue";
import ImportView from "./views/ImportView.vue";
import UsersView from "./views/UsersView.vue";
import AccountDialogs from "./features/account/AccountDialogs.vue";
import KtvDialogs from "./features/ktv/KtvDialogs.vue";
import EditCoordinator from "./features/editing/EditCoordinator.vue";
import EditDialogs from "./features/editing/EditDialogs.vue";
import AddResourcesDialog from "./features/submissions/AddResourcesDialog.vue";
import ReportDialog from "./features/submissions/ReportDialog.vue";
import { useSubmissionStore } from "./features/submissions/submission-store.ts";
import { readReports } from "./services/api/submissions-client.ts";
import { readSiteStatus } from "./services/api/status-client.ts";
import { onBindRequired } from "./services/api/http.ts";
import { useAccountStore } from "./features/account/account-store.ts";
import { useCatalogStore } from "./features/catalog/catalog-store.ts";
import { useKtvStore } from "./features/ktv/ktv-store.ts";
import { useEditingStore } from "./features/editing/editing-store.ts";
import { provideEditingUi } from "./features/editing/editing-ui.ts";
import { provideNotice } from "./composables/notice.ts";
import { loadRuntimeConfig } from "./services/api/runtime-config.ts";
import { writePreference } from "./services/storage/preferences.ts";

const catalog = useCatalogStore(),
  account = useAccountStore(),
  ktv = useKtvStore();
const edit = useEditingStore();
const submissions = useSubmissionStore();
provideEditingUi();
const {
  notice,
  notify,
  pause: pauseNotice,
  resume: resumeNotice,
} = provideNotice();
const accountDialogs = useTemplateRef("accountDialogs"),
  ktvDialogs = useTemplateRef("ktvDialogs");
const coordinator = useTemplateRef("coordinator");
const catalogView = useTemplateRef("catalogView");
const page = ref<PageRoute>({ view: "library" });
const view = computed(() => page.value.view);
const reviewTab = computed(() => page.value.tab ?? "unreviewed");
// 退出登录、切换账号或角色变化时整组丢弃 KeepAlive 缓存，避免串号
const panelCacheKey = computed(
  () => account.epoch + ":" + (account.profile?.role ?? "guest"),
);
// 审核页角标：待入库、待审核与被报错的资源数（去重）；无编辑权限不显示审核入口，也不预拉
const reportedVideos = ref<readonly string[]>([]);
// 待入库的资源不在公开曲库里，数量从状态页接口读
const pendingCount = ref(0);
watch(
  [() => catalog.online && account.canEdit, () => catalog.saved],
  ([canRead]) => {
    if (!canRead) {
      reportedVideos.value = [];
      pendingCount.value = 0;
      return;
    }
    readSiteStatus()
      .then((status) => {
        pendingCount.value = status.catalog.pending;
      })
      .catch(() => {});
    readReports()
      .then((list) => {
        reportedVideos.value = list.map((report) => report.videoId);
      })
      .catch(() => {});
  },
  { immediate: true },
);
function markReported(videoId: string) {
  if (!account.canEdit || reportedVideos.value.includes(videoId)) return;
  reportedVideos.value = [...reportedVideos.value, videoId];
}
const reviewCount = computed(() =>
  account.canEdit && catalog.online
    ? new Set([
        ...catalog.saved.videos
          .filter((video) => video.status === "unreviewed")
          .map((video) => video.id),
        ...reportedVideos.value,
      ]).size + pendingCount.value
    : null,
);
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
let sessionReady = Promise.resolve();
let navigation = 0;
let position = 0;
let replayOffset: number | null = null;

function positionOf(state: unknown): number | undefined {
  if (
    state &&
    typeof state === "object" &&
    "atlasPage" in state &&
    typeof state.atlasPage === "number" &&
    Number.isSafeInteger(state.atlasPage)
  )
    return state.atlasPage;
}

function showPage(target: PageRoute, replace = false) {
  const path = pagePath(target);
  if (replace)
    history.replaceState(
      { ...history.state, atlasPage: position },
      "",
      location.pathname === path ? location.href : path,
    );
  else if (location.pathname !== path)
    history.pushState({ atlasPage: ++position }, "", path);
  page.value = target;
}

const adminPage = (next: View) =>
  next === "subscriptions" || next === "import" || next === "users";

async function navigate(
  next: View,
  options: { tab?: ReviewTab; replace?: boolean; entered?: () => void } = {},
) {
  const ticket = ++navigation;
  const needsAccount = next !== "library" && next !== "status";
  if (needsAccount) await sessionReady;
  if (ticket !== navigation) return;
  leaveEditing(() => {
    if (ticket !== navigation) return;
    if (
      (needsAccount && !accountDialogs.value?.requireAccount()) ||
      (adminPage(next) && !account.isAdmin) ||
      (next === "review" &&
        !accountDialogs.value?.requireEditor("review", () => {
          if (ticket === navigation) void navigate(next, { tab: options.tab });
        }))
    ) {
      if (options.replace) showPage(page.value, true);
      return;
    }
    showPage({ view: next, tab: options.tab }, options.replace);
    options.entered?.();
  });
}

function visitLocation() {
  const { view, tab } = pageAt(location.pathname);
  void navigate(view, { tab, replace: true });
}

function onPopState(event: PopStateEvent) {
  const target = positionOf(event.state);
  if (replayOffset !== null && target === position) {
    const offset = replayOffset;
    replayOffset = null;
    leaveEditing(() => history.go(offset));
    return;
  }
  if (location.pathname === pagePath(page.value)) {
    navigation++;
    position = target ?? position;
    return;
  }
  if (edit.dirty || edit.busy) {
    if (target !== undefined && target !== position) {
      // popstate 发生时地址已变。先回原历史项，确认退出编辑后再重放这次前进或后退。
      replayOffset = target - position;
      history.go(-replayOffset);
    } else {
      const destination = pageAt(location.pathname);
      showPage(page.value, true);
      void navigate(destination.view, { tab: destination.tab });
    }
    return;
  }
  position = target ?? position;
  visitLocation();
}

function openReview(tab: ReviewTab) {
  void navigate("review", { tab });
}
function openSong(songId: string) {
  void navigate("library", {
    entered: async () => {
      if (!catalog.index.songs.has(songId)) await catalog.reload();
      await nextTick();
      if (view.value === "library") await catalogView.value?.locateSong(songId);
    },
  });
}
function openAdd() {
  if (!accountDialogs.value?.requireEditor("add", () => submissions.openAdd()))
    return;
  submissions.openAdd();
}
function enterEditing() {
  if (!catalogReady()) return;
  void navigate("library", { entered: () => void coordinator.value?.enter() });
}
function toggleEditing() {
  if (edit.active) {
    coordinator.value?.exit();
    return;
  }
  if (!accountDialogs.value?.requireEditor("edit", enterEditing)) return;
  enterEditing();
}
function catalogReady() {
  if (catalog.state === "loading") {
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

function returnToLibrary() {
  navigation++;
  showPage({ view: "library" }, true);
}
watch(
  () => [account.profile, account.canEdit] as const,
  ([profile, editable]) => {
    if (view.value === "library" || view.value === "status") return;
    if (
      !profile ||
      (view.value === "review" && !editable) ||
      (adminPage(view.value) && !account.isAdmin)
    )
      returnToLibrary();
  },
);
watch(
  () => account.restoreError,
  (value) => {
    if (value) notify(value, "error");
  },
);

async function initialize() {
  onBindRequired(() => {
    void account.refresh();
    accountDialogs.value?.openBind({
      hint: "绑定 B 站账号后即可编辑曲库",
    });
  });
  const config = await loadRuntimeConfig();
  const enabled = config.mode === "ecs";
  ktv.initialize(
    enabled,
    (code) => ktvDialogs.value?.askToSkip(code) ?? Promise.resolve(false),
    notify,
  );
  void catalog.initialize(enabled);
  await account.initialize(enabled);
}
onMounted(() => {
  position = positionOf(history.state) ?? 0;
  history.replaceState({ ...history.state, atlasPage: position }, "");
  window.addEventListener("popstate", onPopState);
  sessionReady = initialize();
  visitLocation();
});
onBeforeUnmount(() => {
  navigation++;
  window.removeEventListener("popstate", onPopState);
  onBindRequired(null);
});
</script>

<template>
  <AppHeader
    :skin="skin"
    :viewer-name="account.profile?.username ?? ''"
    :viewer-admin="account.isAdmin"
    :view="view"
    :review-count="reviewCount"
    :show-status="catalog.online"
    :room="ktv.room?.roomId"
    :editing="edit.active"
    :edit-busy="edit.busy"
    @set-skin="setSkin"
    @navigate="navigate"
    @account="showAccount"
    @edit="toggleEditing"
    :can-add="!!account.profile && catalog.online"
    @add="openAdd"
    @ktv="ktvDialogs?.showRoom()"
  />
  <EditCoordinator ref="coordinator" />
  <div v-if="catalog.error" class="atlas-frame ktv-status">
    <span role="alert">曲库未能载入：{{ catalog.error }}</span>
    <button type="button" @click="catalog.reload()">重试</button>
  </div>
  <div v-if="ktv.message" class="atlas-frame ktv-status">
    <span role="status">{{ ktv.message }}</span>
    <button v-if="ktv.canResume" type="button" @click="ktv.resumeBatch()">
      继续点歌
    </button>
  </div>
  <KeepAlive :key="panelCacheKey">
    <ReviewView
      v-if="view === 'review' && account.canEdit"
      :tab="reviewTab"
      @update:tab="openReview"
    />
    <StatusView v-else-if="view === 'status'" @review="openReview" />
    <SubscriptionsView
      v-else-if="view === 'subscriptions' && account.isAdmin"
    />
    <ImportView
      v-else-if="view === 'import' && account.isAdmin"
      @open-song="openSong"
    />
    <UsersView v-else-if="view === 'users' && account.isAdmin" />
  </KeepAlive>
  <CatalogView
    ref="catalogView"
    v-show="view === 'library' || view === 'favorites'"
    :active="view === 'library' || view === 'favorites'"
    :view="view === 'favorites' ? 'favorites' : 'library'"
    :loading="catalog.state === 'loading' && !catalog.snapshot.songs.length"
    @require-account="showAccount"
    @connect-ktv="(after) => ktvDialogs?.showRoom(after)"
  />
  <AccountDialogs
    ref="accountDialogs"
    :skin="skin"
    @set-skin="setSkin"
    @signed-out="returnToLibrary"
  />
  <KtvDialogs ref="ktvDialogs" />
  <EditDialogs />
  <AddResourcesDialog v-if="submissions.adding" />
  <ReportDialog v-if="submissions.reporting" @reported="markReported" />
  <ActionToast :notice="notice" @pause="pauseNotice" @resume="resumeNotice" />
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
