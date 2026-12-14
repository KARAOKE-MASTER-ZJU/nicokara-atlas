import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { useAccountStore } from "@/features/account/account-store.ts";
import {
  changeCollection,
  readFavorites,
  readPreferences,
  setDefaultFavorites,
  setResourcePreference,
} from "@/services/api/favorites-client.ts";
import type {
  FavoriteCollection,
  FavoriteSnapshot,
} from "@/services/api/favorites-client.ts";
import { ApiError, errorMessage } from "@/services/api/http.ts";

const defaultCollection: FavoriteCollection = {
  id: "default",
  name: "默认收藏夹",
  itemIds: [],
};
const empty: FavoriteSnapshot = {
  collections: [defaultCollection],
  favorites: [],
};
type Scope = { username: string; epoch: number };
type SavedPosition = { readonly collectionId: string; readonly index: number };

/** 按服务端规则本地更新默认收藏夹与总收藏列表：新收藏追加到默认收藏夹末尾，取消收藏从全部合集移除 */
function applyFavoritesChange(
  current: FavoriteSnapshot,
  ids: readonly string[],
  enabled: boolean,
): FavoriteSnapshot {
  if (!ids.length) return current;
  const target = new Set(ids);
  if (enabled) {
    const assigned = new Set(
      current.collections.flatMap((folder) => folder.itemIds),
    );
    const additions = [...target].filter((id) => !assigned.has(id));
    if (!additions.length) return current;
    const hasDefault = current.collections.some(
      (folder) => folder.id === "default",
    );
    const collections = hasDefault
      ? current.collections.map((folder) =>
          folder.id === "default"
            ? { ...folder, itemIds: [...folder.itemIds, ...additions] }
            : folder,
        )
      : [
          { id: "default", name: "默认收藏夹", itemIds: additions },
          ...current.collections,
        ];
    return {
      collections,
      favorites: [...new Set([...current.favorites, ...additions])],
    };
  }
  return {
    collections: current.collections.map((folder) => ({
      ...folder,
      itemIds: folder.itemIds.filter((id) => !target.has(id)),
    })),
    favorites: current.favorites.filter((id) => !target.has(id)),
  };
}

/** 取消收藏失败时，仅把这一项按原位置插回它原本所在的合集，不影响并发改动过的其他项 */
function restoreRemovedFavorite(
  current: FavoriteSnapshot,
  id: string,
  positions: readonly SavedPosition[],
): FavoriteSnapshot {
  const byCollection = new Map(
    positions.map((entry) => [entry.collectionId, entry.index]),
  );
  const collections = current.collections.map((folder) => {
    const index = byCollection.get(folder.id);
    if (index === undefined || folder.itemIds.includes(id)) return folder;
    const items = [...folder.itemIds];
    items.splice(Math.min(index, items.length), 0, id);
    return { ...folder, itemIds: items };
  });
  return {
    collections,
    favorites: current.favorites.includes(id)
      ? current.favorites
      : [...current.favorites, id],
  };
}

export const useFavoritesStore = defineStore("favorites", () => {
  const account = useAccountStore();
  const snapshot = shallowRef<FavoriteSnapshot>(empty);
  const preferences = shallowRef<ReadonlyMap<string, string>>(new Map());
  const activeId = ref("default");
  const busy = ref(false),
    batchBusy = ref(false),
    loading = ref(false),
    preferenceLoading = ref(false);
  const pendingFavoriteIds = shallowRef<ReadonlySet<string>>(new Set());
  const preferenceBusyIds = shallowRef<ReadonlySet<string>>(new Set());
  const preferenceBusy = computed(() => preferenceBusyIds.value.size > 0);
  const loadError = ref("");
  const collections = computed(() => snapshot.value.collections);
  const active = computed(
    () =>
      collections.value.find((item) => item.id === activeId.value) ??
      defaultCollection,
  );
  const favoriteIds = computed(() => new Set(snapshot.value.favorites));
  const activeIds = computed(() => new Set(active.value.itemIds));
  let loadRevision = 0;
  let loadedEpoch = -1;

  const owner = () =>
    account.profile
      ? { username: account.profile.username, epoch: account.epoch }
      : null;
  const current = (scope: Scope) =>
    owner()?.epoch === scope.epoch && owner()?.username === scope.username;

  function setFlag(
    target: typeof pendingFavoriteIds,
    id: string,
    activeFlag: boolean,
  ) {
    const next = new Set(target.value);
    if (activeFlag) next.add(id);
    else next.delete(id);
    target.value = next;
  }

  function apply(value: FavoriteSnapshot) {
    snapshot.value = value;
    if (!value.collections.some((item) => item.id === activeId.value))
      activeId.value = "default";
  }

  async function refresh(scope = owner()) {
    if (!scope || !current(scope)) return;
    const revision = ++loadRevision;
    loading.value = true;
    loadError.value = "";
    try {
      const result = await readFavorites();
      if (current(scope) && loadRevision === revision) {
        apply(result);
        loadedEpoch = scope.epoch;
      }
    } catch (error) {
      if (current(scope) && loadRevision === revision) {
        loadError.value = "收藏同步失败：" + errorMessage(error);
        if (error instanceof ApiError && error.status === 401)
          account.expire(scope.epoch);
      }
      throw error;
    } finally {
      if (current(scope) && loadRevision === revision) loading.value = false;
    }
  }

  async function loadResourcePreferences(scope: Scope) {
    preferenceLoading.value = true;
    try {
      const data = await readPreferences();
      if (current(scope)) preferences.value = data;
    } catch (error) {
      if (current(scope)) {
        loadError.value = "偏好资源同步失败：" + errorMessage(error);
        if (error instanceof ApiError && error.status === 401)
          account.expire(scope.epoch);
      }
    } finally {
      if (current(scope)) preferenceLoading.value = false;
    }
  }

  watch(
    () => account.epoch,
    () => {
      const scope = owner();
      loadedEpoch = -1;
      snapshot.value = empty;
      preferences.value = new Map();
      activeId.value = "default";
      busy.value =
        batchBusy.value =
        loading.value =
        preferenceLoading.value =
          false;
      pendingFavoriteIds.value = new Set();
      preferenceBusyIds.value = new Set();
      loadError.value = "";
      if (scope) {
        void loadResourcePreferences(scope);
        void refresh(scope).catch(() => {});
      }
    },
    { immediate: true, flush: "sync" },
  );

  async function mutate(operation: (scope: Scope) => Promise<void>) {
    const scope = owner();
    if (!scope) return false;
    if (busy.value) throw new Error("正在同步收藏，请稍候");
    busy.value = true;
    try {
      if (loading.value || loadedEpoch !== scope.epoch) await refresh(scope);
      if (!current(scope)) return false;
      await operation(scope);
      return current(scope);
    } catch (error) {
      if (current(scope) && error instanceof ApiError && error.status === 401)
        account.expire(scope.epoch);
      throw error;
    } finally {
      if (current(scope)) busy.value = false;
    }
  }

  async function updateCollection(
    scope: Scope,
    input: Parameters<typeof changeCollection>[0],
  ) {
    if (!current(scope)) return;
    const result = await changeCollection(input);
    if (current(scope)) apply(result);
  }

  function select(id: string) {
    if (collections.value.some((item) => item.id === id)) activeId.value = id;
  }

  function createCollection(id: string, name: string) {
    return mutate(async (scope) => {
      await updateCollection(scope, {
        action: "create",
        collectionId: id,
        name,
      });
      if (current(scope)) select(id);
    });
  }

  function changeMembership(
    itemIds: readonly string[],
    collectionIds: readonly string[],
    bulk: boolean,
  ) {
    return mutate(async (scope) => {
      for (
        let offset = 0;
        offset < itemIds.length && current(scope);
        offset += 500
      ) {
        await updateCollection(scope, {
          action: "membership",
          itemIds: itemIds.slice(offset, offset + 500),
          collectionIds,
          mode: bulk ? "add" : "replace",
        });
      }
    });
  }

  function reorder(collection: FavoriteCollection, itemIds: readonly string[]) {
    return mutate(async (scope) => {
      try {
        await updateCollection(scope, {
          action: "reorder",
          collectionId: collection.id,
          baseItemIds: collection.itemIds,
          itemIds,
        });
      } catch (error) {
        if (current(scope) && error instanceof ApiError && error.status === 409)
          await refresh(scope).catch(() => {});
        throw error;
      }
    });
  }

  async function setFavorites(ids: readonly string[], enabled: boolean) {
    const scope = owner();
    if (!scope || busy.value || batchBusy.value) return false;
    batchBusy.value = true;
    try {
      if (loading.value || loadedEpoch !== scope.epoch) await refresh(scope);
      if (!current(scope)) return false;
      const remote = new Set(snapshot.value.favorites);
      const itemIds = [...new Set(ids)].filter(
        (id) => remote.has(id) !== enabled,
      );
      for (
        let offset = 0;
        offset < itemIds.length && current(scope);
        offset += 500
      ) {
        const saved = await setDefaultFavorites(
          itemIds.slice(offset, offset + 500),
          enabled,
        );
        if (current(scope))
          apply(applyFavoritesChange(snapshot.value, saved, enabled));
      }
      return current(scope);
    } catch (error) {
      if (current(scope) && error instanceof ApiError && error.status === 401)
        account.expire(scope.epoch);
      throw error;
    } finally {
      if (current(scope)) batchBusy.value = false;
    }
  }

  async function toggleFavorite(id: string) {
    const scope = owner();
    if (!scope || busy.value || pendingFavoriteIds.value.has(id)) return false;
    setFlag(pendingFavoriteIds, id, true);
    let applied = false;
    let enabled = false;
    let previousPositions: SavedPosition[] = [];
    try {
      if (loading.value || loadedEpoch !== scope.epoch) await refresh(scope);
      if (!current(scope)) return false;
      enabled = !favoriteIds.value.has(id);
      if (!enabled) {
        previousPositions = snapshot.value.collections.flatMap((folder) => {
          const index = folder.itemIds.indexOf(id);
          return index >= 0 ? [{ collectionId: folder.id, index }] : [];
        });
      }
      apply(applyFavoritesChange(snapshot.value, [id], enabled));
      applied = true;
      await setDefaultFavorites([id], enabled);
      return current(scope);
    } catch (error) {
      if (current(scope)) {
        if (applied) {
          apply(
            enabled
              ? applyFavoritesChange(snapshot.value, [id], false)
              : restoreRemovedFavorite(snapshot.value, id, previousPositions),
          );
        }
        if (error instanceof ApiError && error.status === 401)
          account.expire(scope.epoch);
      }
      throw error;
    } finally {
      if (current(scope)) setFlag(pendingFavoriteIds, id, false);
    }
  }

  async function togglePreference(songId: string, resourceId: string) {
    const scope = owner();
    if (
      !scope ||
      preferenceLoading.value ||
      preferenceBusyIds.value.has(songId)
    )
      return;
    const previous = preferences.value.get(songId);
    const videoId = previous === resourceId ? null : resourceId;
    setFlag(preferenceBusyIds, songId, true);
    const optimistic = new Map(preferences.value);
    if (videoId) optimistic.set(songId, videoId);
    else optimistic.delete(songId);
    preferences.value = optimistic;
    try {
      await setResourcePreference(songId, videoId);
      if (!current(scope)) return;
      return videoId;
    } catch (error) {
      if (current(scope)) {
        const reverted = new Map(preferences.value);
        if (previous !== undefined) reverted.set(songId, previous);
        else reverted.delete(songId);
        preferences.value = reverted;
        if (error instanceof ApiError && error.status === 401)
          account.expire(scope.epoch);
      }
      throw error;
    } finally {
      if (current(scope)) setFlag(preferenceBusyIds, songId, false);
    }
  }

  return {
    collections,
    favoriteIds,
    active,
    activeIds,
    preferences,
    busy,
    batchBusy,
    loading,
    preferenceBusy,
    preferenceLoading,
    loadError,
    isFavoriteBusy: (id: string) => pendingFavoriteIds.value.has(id),
    isPreferenceBusy: (songId: string) => preferenceBusyIds.value.has(songId),
    refresh,
    select,
    createCollection,
    changeMembership,
    reorder,
    setFavorites,
    toggleFavorite,
    togglePreference,
  };
});
