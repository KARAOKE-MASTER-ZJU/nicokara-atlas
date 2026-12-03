import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { libraryTransport } from "@/services/api/catalog-client.ts";
import { createLibrarySync } from "@/services/sync/library-sync.ts";
import type { SyncState } from "@/services/sync/library-sync.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";

const retryDelays = [2000, 5000, 10000];

export function useLibrarySync() {
  const catalog = useCatalogStore(),
    edit = useEditingStore(),
    account = useAccountStore();
  const configured = ref(false);
  const state = shallowRef<SyncState>({
    status: "local",
    message: "正在载入曲库…",
  });
  const paused = () => edit.active || edit.busy;
  const online = () => navigator.onLine;
  const signedIn = () =>
    !!account.profile && !account.profile.mustChangePassword;
  let retryIndex = 0;
  let retryTimer: number | undefined;

  function clearRetry() {
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  const controller = createLibrarySync({
    api: libraryTransport,
    read: catalog.readCommitted,
    paused,
    online,
    signedIn,
    write: (expected, document, baseline, dirty) =>
      catalog.applySync(expected, document, baseline, dirty, () => !paused()),
    onState(next) {
      state.value = next;
      clearRetry();
      if (next.status === "synced" || next.status === "updated") retryIndex = 0;
      if (next.retryable && !paused() && online()) {
        const delay = retryDelays[retryIndex];
        if (delay !== undefined) {
          retryIndex++;
          retryTimer = window.setTimeout(() => void check(), delay);
        }
      }
    },
  });

  function check() {
    if (configured.value && catalog.state !== "loading")
      return controller.run();
    return Promise.resolve(false);
  }

  function retry() {
    clearRetry();
    retryIndex = 0;
    return check();
  }

  function update() {
    if (configured.value) {
      void check();
      return;
    }
    state.value = {
      status: "local",
      message:
        catalog.state === "loading"
          ? "正在载入曲库…"
          : catalog.state === "error"
            ? "曲库加载未完成，请刷新重试"
            : catalog.readCommitted().cache.dirty
              ? "本地模式 · 修改保存在本机"
              : "本地模式",
    };
  }

  function reconnect() {
    void retry();
  }

  function visibility() {
    if (document.visibilityState === "visible") void check();
  }

  watch(
    [configured, () => catalog.state, () => catalog.localRevision, paused],
    update,
  );
  watch([signedIn, () => account.epoch], () => {
    if (catalog.readCommitted().cache.dirty) update();
  });
  onMounted(() => {
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", reconnect);
    document.addEventListener("visibilitychange", visibility);
  });
  onBeforeUnmount(() => {
    clearRetry();
    window.removeEventListener("online", reconnect);
    window.removeEventListener("offline", reconnect);
    document.removeEventListener("visibilitychange", visibility);
  });

  return {
    configured,
    state,
    retry,
    inspect: controller.inspect,
    resolve: controller.resolve,
  };
}
