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

export const useFavoritesStore = defineStore("favorites", () => {
  const account = useAccountStore();
  const snapshot = shallowRef<FavoriteSnapshot>(empty);
  const preferences = shallowRef<ReadonlyMap<string, string>>(new Map());
  const activeId = ref("default");
  const busy = ref(false),
    loading = ref(false),
    preferenceBusy = ref(false),
    preferenceLoading = ref(false);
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
    account.profile && !account.profile.mustChangePassword
      ? { username: account.profile.username, epoch: account.epoch }
      : null;
  const current = (scope: Scope) =>
    owner()?.epoch === scope.epoch && owner()?.username === scope.username;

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
    [() => account.epoch, () => account.profile?.mustChangePassword],
    () => {
      const scope = owner();
      loadedEpoch = -1;
      snapshot.value = empty;
      preferences.value = new Map();
      activeId.value = "default";
      busy.value =
        loading.value =
        preferenceBusy.value =
        preferenceLoading.value =
          false;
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

  function setFavorites(ids: readonly string[], enabled: boolean) {
    return mutate(async (scope) => {
      const remote = new Set(snapshot.value.favorites);
      const itemIds = [...new Set(ids)].filter(
        (id) => remote.has(id) !== enabled,
      );
      if (itemIds.length)
        try {
          for (
            let offset = 0;
            offset < itemIds.length && current(scope);
            offset += 500
          ) {
            await setDefaultFavorites(
              itemIds.slice(offset, offset + 500),
              enabled,
            );
          }
        } finally {
          if (current(scope)) await refresh(scope);
        }
    });
  }

  function toggleFavorite(id: string) {
    return setFavorites([id], !favoriteIds.value.has(id));
  }

  async function togglePreference(songId: string, resourceId: string) {
    const scope = owner();
    if (!scope || preferenceBusy.value || preferenceLoading.value) return;
    const videoId =
      preferences.value.get(songId) === resourceId ? null : resourceId;
    preferenceBusy.value = true;
    try {
      await setResourcePreference(songId, videoId);
      if (!current(scope)) return;
      const next = new Map(preferences.value);
      if (videoId) next.set(songId, videoId);
      else next.delete(songId);
      preferences.value = next;
      return videoId;
    } catch (error) {
      if (current(scope) && error instanceof ApiError && error.status === 401)
        account.expire(scope.epoch);
      throw error;
    } finally {
      if (current(scope)) preferenceBusy.value = false;
    }
  }

  return {
    collections,
    favoriteIds,
    active,
    activeIds,
    preferences,
    busy,
    loading,
    preferenceBusy,
    preferenceLoading,
    loadError,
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
