import { computed, ref, watch } from "vue";
import type { FilterPanelEditor } from "@/components/ui/filter-panel-editor.ts";
import { useNotice } from "@/composables/notice.ts";
import { dimensionFor } from "@/domain/catalog/facets.ts";
import { groupsIn, moveTag } from "@/domain/library/edit-tags.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

export function useSidebarTagEditor() {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    notify = useNotice();
  const target = ref("");
  watch(ui.draggedTag, (id) => {
    if (!id) target.value = "";
  });

  const api: FilterPanelEditor = {
    highlighted: (key) => target.value === key,
    start(event, id) {
      if (!event.dataTransfer) return;
      ui.draggedTag.value = id;
      event.dataTransfer.setData("text/plain", id);
      event.dataTransfer.effectAllowed = "copyMove";
    },
    finish() {
      ui.draggedTag.value = "";
    },
    over(event, key) {
      if (!ui.draggedTag.value) return;
      event.preventDefault();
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
    drop(event, scope, group) {
      const id = ui.draggedTag.value;
      if (!id) return;
      event.preventDefault();
      ui.draggedTag.value = "";
      if (!group) return;
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-sidebar-tag]")
          : null;
      try {
        edit.change((next) =>
          moveTag(next.data, id, scope, group, row?.dataset.sidebarTag),
        );
        return dimensionFor(scope, group);
      } catch (error) {
        notify(errorMessage(error), "error");
      }
    },
    dropOnTab(event, dimension) {
      const data = edit.draft?.data;
      const dragged = data?.tags.find((tag) => tag.id === ui.draggedTag.value);
      // 属性维度两边都有：按标签当前的范围放进对应一侧的分组
      const scope =
        dimension === "uploaders" ||
        (dimension === "attributes" && dragged?.scope === "video")
          ? "resource"
          : "song";
      return api.drop(
        event,
        scope,
        data
          ? groupsIn(data, scope).find(
              (group) => dimensionFor(scope, group) === dimension,
            )
          : undefined,
      );
    },
    canEdit: (id) => !!edit.draft?.data.tags.some((tag) => tag.id === id),
    editTag(id) {
      ui.show({ kind: "tag", id });
    },
    deleteGroup(group) {
      ui.show({ kind: "group", scope: group.scope, name: group.name });
    },
  };
  return computed(() => (edit.active ? api : undefined));
}
