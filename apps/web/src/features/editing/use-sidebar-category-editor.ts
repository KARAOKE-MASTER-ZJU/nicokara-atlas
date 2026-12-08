import { computed, ref, watch } from "vue";
import type { FilterPanelEditor } from "@/components/ui/filter-panel-editor.ts";
import { useNotice } from "@/composables/notice.ts";
import { parentOf } from "@/domain/catalog/categories.ts";
import { categoryOfFacet, vocalOfFacet } from "@/domain/catalog/facets.ts";
import { moveCategory } from "@/domain/library/edit-categories.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

/**
 * 编辑模式的侧栏：分类可以编辑、拖动排序，也可以和人声一起拖到歌曲 / 资源上
 * 拖到某个分类上 = 放到它所在的那一层、排在它前面；拖到分组空白处 = 顶层最后
 */
export function useSidebarCategoryEditor() {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    notify = useNotice();
  const target = ref("");
  watch(ui.dragged, (id) => {
    if (!id) target.value = "";
  });
  const draggedCategory = () => categoryOfFacet(ui.dragged.value);

  const api: FilterPanelEditor = {
    highlighted: (key) => target.value === key,
    draggable: (id) => !!categoryOfFacet(id) || !!vocalOfFacet(id),
    start(event, id) {
      if (!event.dataTransfer) return;
      ui.dragged.value = id;
      event.dataTransfer.setData("text/plain", id);
      event.dataTransfer.effectAllowed = "copyMove";
    },
    finish() {
      ui.dragged.value = "";
    },
    over(event, key) {
      // 只有分类能在侧栏里排序；放到分类行上，或分类分组的空白处
      if (!draggedCategory() || (key !== "category" && !categoryOfFacet(key)))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      target.value = key;
    },
    leave(event, key) {
      if (
        target.value !== key ||
        (event.currentTarget instanceof Element &&
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget))
      )
        return;
      target.value = "";
    },
    drop(event, before) {
      const id = draggedCategory();
      const anchor = before ? categoryOfFacet(before) : undefined;
      if (!id || (before && !anchor)) return;
      event.preventDefault();
      event.stopPropagation();
      ui.dragged.value = "";
      if (id === anchor) return;
      try {
        edit.change((next) =>
          moveCategory(
            next.data,
            id,
            anchor ? parentOf(anchor, edit.index.categories) : null,
            anchor,
          ),
        );
      } catch (error) {
        notify(errorMessage(error), "error");
      }
    },
    editable: (id) => {
      const category = categoryOfFacet(id);
      return !!category && edit.index.categories.has(category);
    },
    edit(id) {
      const category = categoryOfFacet(id);
      if (category) ui.show({ kind: "category", id: category });
    },
  };
  return computed(() => (edit.active ? api : undefined));
}
