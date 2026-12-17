import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { emptyCatalog } from "@/domain/catalog/model.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { indexCatalog } from "@/domain/catalog/index.ts";
import { catalogForReading } from "@/domain/catalog/snapshot.ts";
import { loadCatalogSeed } from "@/services/api/catalog-seed.ts";
import {
  readCatalog,
  readCatalogDelta,
} from "@/services/api/catalog-client.ts";
import { hasCursor, mergeCatalogDelta } from "@/domain/catalog/delta.ts";
import {
  readCachedCatalog,
  cacheCatalog,
} from "@/services/storage/catalog-cache.ts";

type LoadState = "loading" | "ready" | "error";

// 联网时先显示本机的公开快照，再按服务器版本同步。隔离模式只读示例。
export const useCatalogStore = defineStore("catalog", () => {
  const saved = shallowRef<CatalogSnapshot>(emptyCatalog);
  const snapshot = computed(() => catalogForReading(saved.value));
  const index = computed(() => indexCatalog(snapshot.value));
  const state = ref<LoadState>("loading");
  const error = ref("");
  // 隔离模式没有后端，只能浏览示例曲库
  const online = ref(false);
  let loading: Promise<void> = Promise.resolve();

  async function sync(base: CatalogSnapshot) {
    if (hasCursor(base)) {
      const delta = await readCatalogDelta(base);
      if (delta) {
        const next = mergeCatalogDelta(base, delta);
        if (next) return next;
      }
    }
    return readCatalog();
  }

  async function load() {
    try {
      const base = saved.value;
      const next = online.value ? await sync(base) : await loadCatalogSeed();
      if (next !== base) {
        saved.value = next;
        if (online.value && hasCursor(next))
          void cacheCatalog(next, base.epoch);
      }
      state.value = "ready";
      error.value = "";
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "曲库未能载入";
      if (state.value === "loading") state.value = "error";
    }
  }

  function initialize(connected: boolean) {
    online.value = connected;
    return (loading = (async () => {
      if (connected) {
        const cached = await readCachedCatalog();
        if (cached) {
          saved.value = cached;
          state.value = "ready";
        }
      }
      await load();
    })());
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
