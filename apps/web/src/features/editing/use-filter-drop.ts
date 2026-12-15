import { ref } from "vue";
import { categoryOfFacet, vocalOfFacet } from "@/domain/catalog/facets.ts";
import { addCategory, setVocal } from "@/domain/library/edit-categories.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

/**
 * 歌曲卡片 / 资源行接住从侧栏拖来的筛选项：
 * 分类加到歌曲上（连同上级），人声改资源的人声；有多选时作用于全部选中项。
 * 人声拖到歌曲上只改当前筛选下列出的资源，被筛掉的不动
 */
export function useFilterDrop(kind: "track" | "video", id: () => string) {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    notify = useNotice();
  const highlighted = ref(false);
  // 分类只能加到歌曲上，人声歌曲和资源上都可以改
  const accepts = (facet: string) =>
    !!vocalOfFacet(facet) || (kind === "track" && !!categoryOfFacet(facet));
  function over(event: DragEvent) {
    if (!edit.active || !accepts(ui.dragged.value)) return;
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
    const facet = ui.dragged.value;
    highlighted.value = false;
    if (!edit.active || !accepts(facet)) return;
    event.preventDefault();
    event.stopPropagation();
    ui.dragged.value = "";
    const picks = ui.selection.value.length
      ? ui.selection.value
      : [{ kind, id: id() }];
    const vocal = vocalOfFacet(facet),
      category = categoryOfFacet(facet);
    try {
      if (vocal) {
        const changed = edit.change((next) =>
          setVocal(
            next.data,
            picks,
            vocal,
            ui.visibleVideos.value ?? undefined,
          ),
        );
        notify(
          changed ? "已修改 " + changed + " 个资源的人声" : "人声没有变化",
        );
      } else if (category) {
        const changed = edit.change((next) =>
          addCategory(next.data, picks, category),
        );
        notify(
          changed
            ? "已为 " + changed + " 首歌添加分类（含上级）"
            : "所选歌曲已经有这个分类",
        );
      }
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  }
  return { highlighted, over, leave, drop, dragged: ui.dragged };
}
