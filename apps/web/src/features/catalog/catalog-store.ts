import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { emptyCatalog } from "@/domain/catalog/model.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { indexCatalog } from "@/domain/catalog/index.ts";
import { catalogForReading } from "@/domain/catalog/snapshot.ts";
import { loadCatalogSeed } from "@/services/api/catalog-seed.ts";
import { readCatalog } from "@/services/api/catalog-client.ts";

type LoadState = "loading" | "ready" | "error";

// 曲库以服务器为准：启动时读取一次，保存修改后重新读取
export const useCatalogStore = defineStore("catalog", () => {
  const saved = shallowRef<CatalogSnapshot>(emptyCatalog);
  const snapshot = computed(() => catalogForReading(saved.value));
  const index = computed(() => indexCatalog(snapshot.value));
  const state = ref<LoadState>("loading");
  const error = ref("");
  // 隔离模式没有后端，只能浏览示例曲库
  const online = ref(false);
  let loading: Promise<void> = Promise.resolve();

  async function load() {
    try {
      saved.value = online.value
        ? await readCatalog()
        : await loadCatalogSeed();
      state.value = "ready";
      error.value = "";
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "曲库未能载入";
      if (state.value === "loading") state.value = "error";
    }
  }

  function initialize(connected: boolean) {
    online.value = connected;
    return (loading = load());
  }

  /** 重新读取服务器上的曲库，例如保存修改之后 */
  function reload() {
    return (loading = loading.then(load));
  }

  return {
    saved,
    snapshot,
    index,
    state,
    error,
    online,
    initialize,
    reload,
    whenStable: () => loading,
  };
});
