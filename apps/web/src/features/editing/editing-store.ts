import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { draftFrom, draftSnapshot } from "@/domain/library/document.ts";
import type { LibraryDraft } from "@/domain/library/document.ts";
import { draftChanges } from "@/domain/library/changes.ts";
import { addCategory } from "@/domain/library/edit-categories.ts";
import {
  editableKeywords,
  editableNames,
  renameSong,
  setVideoKeywords,
} from "@/domain/library/edit-songs.ts";
import type { SongNames } from "@/domain/library/edit-songs.ts";
import { catalogForReading } from "@/domain/catalog/snapshot.ts";
import { indexCatalog } from "@/domain/catalog/index.ts";
import { saveChanges } from "@/services/api/catalog-client.ts";
import { ApiError } from "@/services/api/http.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";

interface Draft {
  data: LibraryDraft;
  readonly owner: string;
}

type InlineTarget =
  | { readonly id: string; readonly mode: "name"; values: SongNames }
  | {
      readonly id: string;
      readonly mode: "category";
      values: { categoryId: string };
    }
  // 资源的关键词（id 是资源 id）
  | {
      readonly id: string;
      readonly mode: "keywords";
      values: { keywords: string[] };
    };

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * 编辑模式：在草稿上修改，可以撤销；退出时把改动一次性提交给服务器
 * 别人先改过同一条记录时整批不生效，提示刷新后重做
 */
export const useEditingStore = defineStore("editing", () => {
  const account = useAccountStore(),
    catalog = useCatalogStore();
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
      (inlineDirty.value || !same(draft.value.data, original.value?.data)),
  );
  const canUndo = computed(() => !!undoStack.value.length);
  // 编辑期间列表仍按进入编辑时的曲名排，改错曲名的歌还在原来的位置
  const originalTitles = computed(
    () =>
      new Map(original.value?.data.songs.map((song) => [song.id, song.title])),
  );
  const index = computed(() =>
    draft.value
      ? indexCatalog(
          catalogForReading(
            draftSnapshot(
              draft.value.data,
              catalog.saved.version,
              catalog.saved.uploaders,
            ),
          ),
          originalTitles.value,
        )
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
        : mode === "keywords"
          ? { id, mode, values: editableKeywords(data, id) }
          : { id, mode, values: { categoryId: "" } };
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
      if (form.mode === "name") renameSong(next.data, form.id, form.values);
      else if (form.mode === "keywords")
        setVideoKeywords(next.data, form.id, form.values);
      else if (
        !addCategory(
          next.data,
          [{ id: form.id, kind: "track" }],
          form.values.categoryId,
        )
      ) {
        throw new Error("请选择可添加的分类");
      }
    });
    closeInline();
  }

  async function begin() {
    const owner = account.profile?.username;
    if (!owner || active.value || busy.value) return;
    if (!catalog.online) throw new Error("本地预览没有连接服务器，不能编辑");
    if (catalog.state !== "ready") throw new Error("请等待曲库载入完成");
    busy.value = true;
    try {
      await catalog.whenStable();
      const value: Draft = { data: draftFrom(catalog.saved), owner };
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
    const target = inline.value;
    const records: readonly { id: string }[] | undefined = target
      ? target.mode === "keywords"
        ? next.data.videos
        : next.data.songs
      : undefined;
    if (
      inlineDirty.value &&
      target &&
      !records?.some((item) => item.id === target.id)
    ) {
      throw new Error("请先应用或取消当前行内修改");
    }
    if (!same(next.data, before.data)) {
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

  /**
   * 提交改动并重新读取曲库
   * @returns 保存成功（或没有改动）时为 true
   */
  async function save() {
    if (!draft.value || busy.value) return false;
    if (inlineDirty.value) applyInline();
    const value = draft.value;
    if (!value || account.profile?.username !== value.owner) {
      throw new Error("请重新登录当前账号再保存");
    }
    const changes = draftChanges(original.value!.data, value.data);
    if (!changes.length) {
      discard();
      return true;
    }
    busy.value = true;
    try {
      await saveChanges(changes);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STALE")
        throw new ApiError(
          "有人先修改了其中的记录，本次修改未保存。请退出编辑、刷新后重做",
          409,
          "STALE",
        );
      throw error;
    } finally {
      busy.value = false;
    }
    discard();
    await catalog.reload();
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
