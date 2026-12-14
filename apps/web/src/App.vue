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
type View =
  | "library"
  | "favorites"
  | "status"
  | "review"
  | "subscriptions"
  | "import"
  | "users";
const view = ref<View>("library");
// 从状态页点数字进审核页时，直接打开对应分类（递增令牌让 KeepAlive 下的审核页也能切换）
const reviewTab = ref<"pending" | "unreviewed" | "reported" | "rejected">(
  "unreviewed",
);
const reviewTabRequest = ref(0);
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
function navigate(
  next: View,
  tab?: "pending" | "unreviewed" | "reported" | "rejected",
) {
  leaveEditing(() => {
    // 曲库和状态页不用登录
    if (
      next !== "library" &&
      next !== "status" &&
      !accountDialogs.value?.requireAccount()
    )
      return;
    const enterReview = () => {
      if (tab) {
        reviewTab.value = tab;
        reviewTabRequest.value++;
      }
      view.value = "review";
    };
    if (
      next === "review" &&
      !accountDialogs.value?.requireEditor("review", enterReview)
    )
      return;
    if (next === "review") enterReview();
    else view.value = next;
  });
}
function openReview(tab: "pending" | "unreviewed" | "reported" | "rejected") {
  navigate("review", tab);
}
async function openSong(songId: string) {
  if (!catalog.index.songs.has(songId)) await catalog.reload();
  view.value = "library";
  await nextTick();
  await catalogView.value?.locateSong(songId);
}
function openAdd() {
  if (!accountDialogs.value?.requireEditor("add", () => submissions.openAdd()))
    return;
  submissions.openAdd();
}
function enterEditing() {
  if (!catalogReady()) return;
  view.value = "library";
  void coordinator.value?.enter();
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

watch(
  () => [account.profile, account.canEdit] as const,
  ([value, editable]) => {
    if (view.value === "status") return;
    if (
      !value ||
      (view.value === "review" && !editable) ||
      (["subscriptions", "import", "users"].includes(view.value) &&
        value.role !== "admin")
    )
      view.value = "library";
  },
);
watch(
  () => account.restoreError,
  (value) => {
    if (value) notify(value, "error");
  },
);

onMounted(async () => {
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
  void account.initialize(enabled);
  void catalog.initialize(enabled);
});
onBeforeUnmount(() => onBindRequired(null));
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
      :initial-tab="reviewTab"
      :tab-request="reviewTabRequest"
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
    @signed-out="view = 'library'"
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
