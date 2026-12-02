import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { equal } from "@atlas/shared/rules/library-changes";
import { draftFrom } from "../../domain/library/document.ts";
import type { LibraryDraft } from "../../domain/library/document.ts";
import { assignTag, prepareTags } from "../../domain/library/edit-tags.ts";
import { editableNames, renameSong } from "../../domain/library/edit-songs.ts";
import { catalogForReading } from "../../domain/catalog/snapshot.ts";
import { indexCatalog } from "../../domain/catalog/index.ts";
import {
  hasVersion,
  saveVersion,
} from "../../services/storage/catalog-history.ts";
import { useAccountStore } from "../account/account-store.ts";
import { useCatalogStore } from "../catalog/catalog-store.ts";
import { useFavoritesStore } from "../favorites/favorites-store.ts";

interface Draft {
  data: LibraryDraft;
  favoriteIds: readonly string[];
  readonly owner: string;
}

type InlineTarget =
  | {
      readonly id: string;
      readonly mode: "name";
      values: ReturnType<typeof editableNames>;
    }
  | { readonly id: string; readonly mode: "tag"; values: { tagId: string } };

export const useEditingStore = defineStore("editing", () => {
  const account = useAccountStore(),
    catalog = useCatalogStore(),
    favorites = useFavoritesStore();
  const draft = shallowRef<Draft | null>(null),
    original = shallowRef<Draft | null>(null);
  const undoStack = shallowRef<readonly Draft[]>([]);
  const busy = ref(false);
  const inline = ref<InlineTarget | null>(null);
  let initialInline = "";
  const inlineDirty = computed(
    () =>
      !!inline.value && JSON.stringify(inline.value.values) !== initialInline,
  );
  const active = computed(() => !!draft.value);
  const dirty = computed(
    () =>
      !!draft.value &&
      (inlineDirty.value || !equal(draft.value, original.value)),
  );
  const canUndo = computed(() => !!undoStack.value.length);
  const index = computed(() =>
    draft.value
      ? indexCatalog(catalogForReading(draft.value.data))
      : catalog.index,
  );

  function toggleInline(id: string, mode: InlineTarget["mode"]) {
    const data = draft.value?.data;
    if (busy.value || !data) return;
    const previous = inline.value;
    if (inlineDirty.value) throw new Error("请先应用或取消当前行内修改");
    closeInline();
    if (previous?.id === id && previous.mode === mode) return;
    const form: InlineTarget =
      mode === "name"
        ? { id, mode, values: editableNames(data, id) }
        : { id, mode, values: { tagId: "" } };
    initialInline = JSON.stringify(form.values);
    inline.value = form;
  }

  function closeInline() {
    inline.value = null;
  }

  function applyInline() {
    const form = inline.value;
    if (!form) return;
    change((next) => {
      if (form.mode === "name")
        renameSong(next.data, form.id, form.values, () => crypto.randomUUID());
      else if (
        !form.values.tagId ||
        !assignTag(next.data, { id: form.id, kind: "track" }, form.values.tagId)
      ) {
        throw new Error("请选择可添加的标签");
      }
    });
    closeInline();
  }

  async function begin() {
    const owner = account.profile?.username;
    if (!owner || active.value || busy.value) return;
    if (catalog.state === "loading") throw new Error("请等待曲库载入完成");
    if (catalog.storageError) throw new Error(catalog.storageError);
    busy.value = true;
    try {
      await catalog.whenStable();
      const favoriteIds = await favorites.favoritesForSnapshot(owner);
      const value: Draft = {
        data: draftFrom(catalog.snapshot),
        favoriteIds,
        owner,
      };
      try {
        if (!(await hasVersion()))
          await saveVersion("初始版本", value.data, value.favoriteIds, owner);
      } catch {
        /* History is independent of the editable catalog. */
      }
      if (account.profile?.username === owner)
        original.value = draft.value = value;
    } finally {
      busy.value = false;
    }
  }

  function change<T>(operation: (next: Draft) => T) {
    const before = draft.value;
    if (!before || busy.value) throw new Error("请先进入编辑模式");
    const next: Draft = { ...before, data: draftFrom(before.data) };
    const result = operation(next);
    if (
      inlineDirty.value &&
      inline.value &&
      !next.data.tracks.some((track) => track.id === inline.value?.id)
    ) {
      throw new Error("请先应用或取消当前行内修改");
    }
    if (!equal(next, before)) {
      undoStack.value = [...undoStack.value, before].slice(-30);
      draft.value = next;
    }
    return result;
  }

  function undo() {
    if (
      !draft.value ||
      busy.value ||
      inlineDirty.value ||
      !undoStack.value.length
    )
      return false;
    const prior = undoStack.value.at(-1);
    if (!prior) return false;
    closeInline();
    draft.value = prior;
    undoStack.value = undoStack.value.slice(0, -1);
    return true;
  }

  function discard() {
    if (busy.value) return;
    closeInline();
    draft.value = original.value = null;
    undoStack.value = [];
  }

  async function save() {
    if (!draft.value || busy.value) return false;
    if (inlineDirty.value) applyInline();
    const value = draft.value;
    if (
      !value ||
      account.profile?.username !== value.owner ||
      account.profile.mustChangePassword
    ) {
      throw new Error("请重新登录当前账号再保存");
    }
    if (!dirty.value) {
      discard();
      return true;
    }
    const next = draftFrom(value.data);
    prepareTags(next);
    const restored = equal(value.favoriteIds, original.value?.favoriteIds)
      ? undefined
      : { owner: value.owner, ids: value.favoriteIds };
    busy.value = true;
    try {
      await catalog.saveLocal(next, restored);
      if (restored) favorites.installLocalFavorites(restored);
      try {
        await saveVersion("编辑保存", next, value.favoriteIds, value.owner);
      } catch {
        window.alert("版本备份失败，但本次修改仍会保存");
      }
    } finally {
      busy.value = false;
    }
    discard();
    return true;
  }

  return {
    draft,
    active,
    busy,
    dirty,
    inline,
    inlineDirty,
    canUndo,
    index,
    toggleInline,
    applyInline,
    closeInline,
    begin,
    change,
    undo,
    discard,
    save,
  };
});
