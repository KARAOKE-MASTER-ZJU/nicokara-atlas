import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { emptyCatalog } from "../../domain/catalog/model.ts";
import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import { indexCatalog } from "../../domain/catalog/index.ts";
import { catalogForReading } from "../../domain/catalog/snapshot.ts";
import type { OwnedFavorites } from "../../domain/library/document.ts";
import { baselineVersion } from "../../domain/library/local-baseline.ts";
import { loadCatalogSeed } from "../../services/api/catalog-seed.ts";
import {
  loadCachedCatalog,
  saveCachedCatalog,
  writeCachedCatalog,
} from "../../services/storage/catalog-cache.ts";
import type { CatalogCache } from "../../services/storage/catalog-cache.ts";

type LoadState = "loading" | "ready" | "error";
const emptyCache: CatalogCache = {
  stored: null,
  document: null,
  baseline: null,
  version: null,
  dirty: false,
};

export const useCatalogStore = defineStore("catalog", () => {
  const saved = shallowRef<CatalogSnapshot>(emptyCatalog);
  const cache = shallowRef<CatalogCache>(emptyCache);
  const snapshot = computed(() => catalogForReading(saved.value));
  const index = computed(() => indexCatalog(snapshot.value));
  const pendingReviews = computed(
    () =>
      saved.value.tracks.filter(
        (song) => song.importReview?.status === "pending",
      ).length,
  );
  const state = ref<LoadState>("loading");
  const storageError = ref("");
  const localRevision = ref(0);
  let readable = false;
  let pending: Promise<unknown> = Promise.resolve();

  function queue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  function install(next: CatalogCache) {
    cache.value = next;
    if (next.document) saved.value = next.document;
    state.value = "ready";
  }

  async function initialize() {
    try {
      cache.value = await loadCachedCatalog();
      readable = true;
    } catch (error) {
      storageError.value =
        error instanceof Error ? error.message : "无法读取本机曲库";
    }
    if (cache.value.document) {
      install(cache.value);
      return;
    }
    try {
      saved.value = await loadCatalogSeed();
      state.value = "ready";
    } catch {
      state.value = "error";
    }
  }

  async function persistLocal(
    document: CatalogSnapshot,
    favorites?: OwnedFavorites,
  ) {
    if (!readable)
      throw new Error(storageError.value || "本机曲库存储尚未就绪");
    if (state.value === "loading") throw new Error("请等待曲库载入完成");
    install(
      await saveCachedCatalog({
        document,
        previous: saved.value,
        expected: cache.value,
        favorites,
      }),
    );
    localRevision.value++;
  }

  function saveLocal(
    document: CatalogSnapshot,
    favorites?: OwnedFavorites,
    expectedDocument?: CatalogSnapshot,
  ) {
    return queue(async () => {
      if (expectedDocument && saved.value !== expectedDocument)
        throw new Error("曲库已有更新，请重新核对后重试");
      await persistLocal(document, favorites);
    });
  }

  function updateLocal<T>(
    transform: (current: CatalogSnapshot) => {
      document: CatalogSnapshot;
      result: T;
    },
  ) {
    return queue(async () => {
      const current = saved.value;
      const { document, result } = transform(current);
      if (document !== current) await persistLocal(document);
      return result;
    });
  }

  function readCommitted() {
    return { document: saved.value, cache: cache.value };
  }

  function applySync(
    expected: CatalogCache,
    document: CatalogSnapshot,
    baseline: string | null,
    dirty: boolean,
    allowed: () => boolean,
  ) {
    return queue(async () => {
      if (!allowed() || cache.value !== expected) return false;
      if (!readable && dirty)
        throw new Error(storageError.value || "本机曲库存储尚未就绪");
      if (!readable)
        install({
          stored: null,
          document,
          baseline,
          dirty,
          version: baselineVersion(baseline),
        });
      else
        install(
          await writeCachedCatalog({ expected, document, baseline, dirty }),
        );
      return true;
    });
  }

  return {
    saved,
    snapshot,
    index,
    pendingReviews,
    state,
    storageError,
    localRevision,
    initialize,
    saveLocal,
    updateLocal,
    readCommitted,
    applySync,
    whenStable: () => pending,
  };
});
