import { ref } from "vue";
import { assignTag } from "../../domain/library/edit-tags.ts";
import { useNotice } from "../../composables/notice.ts";
import { errorMessage } from "../../services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

export function useTagDrop(kind: "track" | "video", id: () => string) {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    notify = useNotice();
  const highlighted = ref(false);
  function over(event: DragEvent) {
    if (!edit.active || !ui.draggedTag.value) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    highlighted.value = true;
  }
  function leave(event: DragEvent) {
    if (
      event.currentTarget instanceof Element &&
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    )
      return;
    highlighted.value = false;
  }
  function drop(event: DragEvent) {
    const tag = ui.draggedTag.value;
    highlighted.value = false;
    if (!tag || !edit.active) return;
    event.preventDefault();
    event.stopPropagation();
    ui.draggedTag.value = "";
    try {
      const changed = edit.change((next) =>
        assignTag(next.data, { kind, id: id() }, tag, ui.selection.value),
      );
      notify(
        changed
          ? "已为 " + changed + " 个条目添加标签"
          : "没有可添加此标签的条目",
      );
    } catch (error) {
      notify(errorMessage(error));
    }
  }
  return { highlighted, over, leave, drop, dragged: ui.draggedTag };
}
