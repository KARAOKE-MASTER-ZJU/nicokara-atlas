import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { useAccountStore } from "../account/account-store.ts";
import {
  changeCollection,
  readFavorites,
  readPreferences,
  setDefaultFavorites,
  setResourcePreference,
} from "../../services/api/favorites-client.ts";
import type {
  FavoriteCollection,
  FavoriteSnapshot,
} from "../../services/api/favorites-client.ts";
import { ApiError, errorMessage } from "../../services/api/http.ts";
import {
  readRestoredFavorites,
  writeRestoredFavorites,
} from "../../services/storage/catalog-cache.ts";
import { localCollections } from "../../domain/favorites/local-restore.ts";
import type { OwnedFavorites } from "../../domain/library/document.ts";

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
  const restored = shallowRef<readonly string[] | null>(null);
  const preferences = shallowRef<ReadonlyMap<string, string>>(new Map());
  const activeId = ref("default");
  const busy = ref(false),
    loading = ref(false),
    preferenceBusy = ref(false),
    preferenceLoading = ref(false);
  const loadError = ref("");
  const collections = computed(() =>
    restored.value
      ? localCollections(snapshot.value.collections, restored.value)
      : snapshot.value.collections,
  );
  const active = computed(
    () =>
      collections.value.find((item) => item.id === activeId.value) ??
      defaultCollection,
  );
  const favoriteIds = computed(
    () => new Set(restored.value ?? snapshot.value.favorites),
  );
  const activeIds = computed(() => new Set(active.value.itemIds));
  let loadRevision = 0;
  let loadedEpoch = -1;
  let localRevision = 0;
  let snapshotReady: Promise<unknown> = Promise.resolve();

  const owner = () =>
    account.profile && !account.profile.mustChangePassword
      ? { username: account.profile.username, epoch: account.epoch }
      : null;
  const current = (scope: Scope) =>
    owner()?.epoch === scope.epoch && owner()?.username === scope.username;

  function installLocalFavorites(value: OwnedFavorites) {
    if (owner()?.username !== value.owner) return;
    localRevision++;
    restored.value = value.ids;
  }

  async function replaceLocalFavorites(scope: Scope, ids: readonly string[]) {
    await writeRestoredFavorites(scope.username, ids);
    if (current(scope)) installLocalFavorites({ owner: scope.username, ids });
  }

  async function updateLocalMembership(
    scope: Scope,
    touched: readonly string[],
  ) {
    if (!restored.value || !current(scope)) return;
    const changed = new Set(touched),
      remote = new Set(snapshot.value.favorites);
    const ids = restored.value.filter(
      (id) => !changed.has(id) || remote.has(id),
    );
    await replaceLocalFavorites(scope, [
      ...new Set([...ids, ...touched.filter((id) => remote.has(id))]),
    ]);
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
    [() => account.epoch, () => account.profile?.mustChangePassword],
    () => {
      const scope = owner();
      loadedEpoch = -1;
      const revision = ++localRevision;
      restored.value = null;
      snapshot.value = empty;
      preferences.value = new Map();
      activeId.value = "default";
      busy.value =
        loading.value =
        preferenceBusy.value =
        preferenceLoading.value =
          false;
      loadError.value = "";
      snapshotReady = Promise.resolve();
      if (scope) {
        void loadResourcePreferences(scope);
        const local = readRestoredFavorites(scope.username)
          .then((ids) => {
            if (current(scope) && localRevision === revision)
              restored.value = ids;
          })
          .catch(() => {});
        snapshotReady = Promise.all([refresh(scope).catch(() => {}), local]);
      }
    },
    { immediate: true, flush: "sync" },
  );

  async function favoritesForSnapshot(username: string) {
    const scope = owner();
    if (!scope || scope.username !== username)
      throw new Error("请先登录原账号");
    await snapshotReady;
    if (!current(scope)) throw new Error("账号已更换，请重试");
    return [...favoriteIds.value];
  }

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
      await updateLocalMembership(scope, itemIds);
    });
  }

  function reorder(collection: FavoriteCollection, itemIds: readonly string[]) {
    return mutate(async (scope) => {
      if (restored.value) {
        const collectionIds = new Set(collection.itemIds);
        let position = 0;
        await replaceLocalFavorites(
          scope,
          restored.value.map((id) =>
            collectionIds.has(id) ? (itemIds[position++] ?? id) : id,
          ),
        );
        return;
      }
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
      await updateLocalMembership(scope, ids);
    });
  }

  function toggleFavorite(id: string) {
    return setFavorites([id], !favoriteIds.value.has(id));
  }

  async function togglePreference(trackId: string, resourceId: string) {
    const scope = owner();
    if (!scope || preferenceBusy.value || preferenceLoading.value) return;
    const videoId =
      preferences.value.get(trackId) === resourceId ? null : resourceId;
    preferenceBusy.value = true;
    try {
      await setResourcePreference(trackId, videoId);
      if (!current(scope)) return;
      const next = new Map(preferences.value);
      if (videoId) next.set(trackId, videoId);
      else next.delete(trackId);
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
    installLocalFavorites,
    favoritesForSnapshot,
  };
});
