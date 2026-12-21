import { computed, ref, watch } from "vue";
import type {
  DropPlace,
  FilterPanelEditor,
} from "@/components/ui/filter-panel-editor.ts";
import { useNotice } from "@/composables/notice.ts";
import { ancestorsOf } from "@/domain/catalog/categories.ts";
import { categoryOfFacet, vocalOfFacet } from "@/domain/catalog/facets.ts";
import { moveCategory } from "@/domain/library/edit-categories.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

/**
 * 编辑模式的侧栏：分类可以编辑、拖动排序或换上级（受信任账号），也可以和人声一起拖到歌曲 / 资源上
 * 拖到某个分类上：上沿排在它前面、下沿排在它后面、中间放进它里面；拖到分组空白处 = 顶层最后
 */
export function useSidebarCategoryEditor() {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    account = useAccountStore(),
    notify = useNotice();
  const target = ref<{ key: string; place: DropPlace } | null>(null);
  watch(ui.dragged, (id) => {
    if (!id) target.value = null;
  });
  const draggedCategory = () => categoryOfFacet(ui.dragged.value);

  function updateMoveTarget(
    key: string,
    place: DropPlace = "inside",
  ): "ok" | "blocked" | "ignore" {
    // 只有分类能在侧栏里移动；放到分类行上，或分类分组的空白处
    const id = draggedCategory();
    const anchor = categoryOfFacet(key);
    if (!account.canCurate || !id || (key !== "category" && !anchor))
      return "ignore";
    // 放到自己或自己的下级上：不给落点，也不能冒泡到分组（否则会当成放到顶层最后）
    if (
      anchor &&
      (anchor === id || ancestorsOf(anchor, edit.index.categories).includes(id))
    ) {
      target.value = null;
      return "blocked";
    }
    target.value = { key, place: anchor ? place : "inside" };
    return "ok";
  }

  function applyMove(
    key: string | null,
  ): { key: string; place: DropPlace } | null {
    const id = draggedCategory();
    const anchor = key ? categoryOfFacet(key) : undefined;
    const expectedKey = key ?? "category";
    const place = target.value?.key === expectedKey ? target.value.place : "";
    if (!id || (key && !anchor) || !place) return null;
    ui.dragged.value = "";
    try {
      edit.change((next) =>
        moveCategory(
          next.data,
          id,
          !anchor
            ? { inside: null }
            : place === "inside"
              ? { inside: anchor }
              : place === "before"
                ? { before: anchor }
                : { after: anchor },
        ),
      );
      return { key: expectedKey, place };
    } catch (error) {
      notify(errorMessage(error), "error");
      return null;
    }
  }

  const api: FilterPanelEditor = {
    highlighted: (key) => (target.value?.key === key ? target.value.place : ""),
    draggable: (id) => !!categoryOfFacet(id) || !!vocalOfFacet(id),
    movable: (id) => account.canCurate && !!categoryOfFacet(id),
    start(event, id) {
      if (!event.dataTransfer) return;
      ui.dragged.value = id;
      event.dataTransfer.setData("text/plain", id);
      event.dataTransfer.effectAllowed = "copyMove";
    },
    finish() {
      ui.dragged.value = "";
    },
    over(event, key, place = "inside") {
      const status = updateMoveTarget(key, place);
      if (status === "ignore") return;
      event.stopPropagation();
      if (status === "blocked") {
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    },
    leave(event, key) {
      if (
        target.value?.key !== key ||
        (event.currentTarget instanceof Element &&
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget))
      )
        return;
      target.value = null;
    },
    drop(event, key) {
      const id = draggedCategory();
      const anchor = key ? categoryOfFacet(key) : undefined;
      const place =
        target.value?.key === (key ?? "category") ? target.value.place : "";
      if (!id || (key && !anchor) || !place) return;
      event.preventDefault();
      event.stopPropagation();
      applyMove(key);
    },
    beginTouchDrag(id) {
      if (!account.canCurate || !categoryOfFacet(id)) return false;
      ui.dragged.value = id;
      return true;
    },
    moveOver(key, place = "inside") {
      if (!key) {
        target.value = null;
        return false;
      }
      return updateMoveTarget(key, place) === "ok";
    },
    commitTouchDrag() {
      const current = target.value;
      if (!current) {
        ui.dragged.value = "";
        return null;
      }
      return applyMove(current.key === "category" ? null : current.key);
    },
    editable: (id) => {
      const category = categoryOfFacet(id);
      return (
        account.canCurate && !!category && edit.index.categories.has(category)
      );
    },
    edit(id) {
      const category = categoryOfFacet(id);
      if (category) ui.show({ kind: "category", id: category });
    },
  };
  return computed(() => (edit.active ? api : undefined));
}
