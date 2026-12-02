import { ref, shallowRef } from "vue";
import {
  commitFavoriteOrder,
  moveFavoriteSong,
  numberFavoriteSongs,
} from "../../domain/favorites/order.ts";
import type { FavoriteCollection } from "../../services/api/favorites-client.ts";
import { errorMessage } from "../../services/api/http.ts";

interface Draft {
  collection: FavoriteCollection;
  groups: ReadonlyMap<string, readonly string[]>;
  base: readonly string[];
  order: readonly string[];
  numbers: ReadonlyMap<string, string>;
  expanded: ReadonlySet<string>;
}

export function useFavoriteOrder() {
  const draft = shallowRef<Draft | null>(null);
  const inputError = ref("");
  const saveError = ref("");

  function start(
    collection: FavoriteCollection,
    groups: Draft["groups"],
    expanded: ReadonlySet<string>,
  ) {
    const order = [...groups.keys()];
    draft.value = {
      collection,
      groups,
      base: order,
      order,
      numbers: new Map(),
      expanded: new Set(expanded),
    };
    inputError.value = saveError.value = "";
  }

  function cancel() {
    const expanded = draft.value?.expanded;
    draft.value = null;
    inputError.value = saveError.value = "";
    return expanded;
  }

  function number(id: string, raw: string) {
    const previous = draft.value;
    if (!previous) return;
    const numbers = new Map(previous.numbers);
    if (raw.trim()) numbers.set(id, raw.trim());
    else numbers.delete(id);
    saveError.value = "";
    try {
      draft.value = {
        ...previous,
        numbers,
        order: numberFavoriteSongs(previous.base, numbers),
      };
      inputError.value = "";
    } catch (error) {
      draft.value = { ...previous, numbers };
      inputError.value = errorMessage(error);
    }
  }

  function move(id: string, target: string, after: boolean) {
    const previous = draft.value;
    if (!previous) return;
    const order = moveFavoriteSong(previous.order, id, target, after);
    if (order === previous.order) return;
    inputError.value = saveError.value = "";
    draft.value = { ...previous, order, base: order, numbers: new Map() };
  }

  async function save(
    reorder: (
      collection: FavoriteCollection,
      ids: readonly string[],
    ) => Promise<boolean>,
  ) {
    const state = draft.value;
    if (!state || inputError.value) return;
    try {
      if (
        await reorder(
          state.collection,
          commitFavoriteOrder(
            state.order,
            state.groups,
            state.collection.itemIds,
          ),
        )
      ) {
        if (draft.value === state) return cancel();
      }
    } catch (error) {
      if (draft.value === state) saveError.value = errorMessage(error);
    }
  }

  return { draft, inputError, saveError, start, cancel, number, move, save };
}
