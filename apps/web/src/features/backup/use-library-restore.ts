import { validateLibrary } from "@atlas/shared/rules/backup-data";
import type { AtlasBackup } from "@atlas/shared/rules/backup-data";
import { favoritesForOwner } from "@/domain/library/document.ts";
import {
  readVersion,
  saveVersion,
} from "@/services/storage/catalog-history.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";

export function useLibraryRestore() {
  const account = useAccountStore(),
    catalog = useCatalogStore(),
    favorites = useFavoritesStore();

  async function restore(
    document: unknown,
    savedIds: readonly string[],
    savedOwner: string | null | undefined,
    reason: string,
  ) {
    const validated = validateLibrary(document);
    const { tags, tracks, versions, videos } = validated;
    const owner = account.profile?.username;
    if (!owner || account.profile?.mustChangePassword)
      throw new Error("请先登录再恢复");
    const current = await favorites.favoritesForSnapshot(owner);
    const restored = favoritesForOwner(current, owner, savedIds, savedOwner);
    const previous = catalog.saved;
    await saveVersion(reason, previous, current, owner);
    if (account.profile?.username !== owner)
      throw new Error("账号已更换，请重新选择备份");
    const localFavorites =
      restored === current ? undefined : { owner, ids: restored };
    await catalog.saveLocal(
      { tags, tracks, versions, videos },
      localFavorites,
      previous,
    );
    if (localFavorites) favorites.installLocalFavorites(localFavorites);
  }

  const restoreBackup = (value: AtlasBackup) =>
    restore(
      value.library,
      value.favorites,
      value.favoritesOwner,
      "JSON 恢复前自动备份",
    );

  async function restoreHistory(id: number) {
    const row = await readVersion(id);
    if (!row) throw new Error("版本不存在");
    const ids = Array.isArray(row.data.favorites)
      ? row.data.favorites.filter((id) => typeof id === "string" && id.length)
      : [];
    await restore(row.data, ids, row.favoritesOwner, "恢复前自动备份");
  }
  return { restoreBackup, restoreHistory };
}
