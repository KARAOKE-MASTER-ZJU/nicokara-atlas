import { ref, watch } from "vue";
import { categoryOfFacet, vocalOfFacet } from "@/domain/catalog/facets.ts";
import { addCategory, setVocal } from "@/domain/library/edit-categories.ts";
import { moveResource } from "@/domain/library/move-resource.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

/**
 * 歌曲卡片 / 资源行接住编辑模式下的拖放：
 * - 侧栏拖来的分类加到歌曲上（连同上级），人声改资源的人声；有多选时作用于全部选中项。
 *   人声拖到歌曲上只改当前筛选下列出的资源，被筛掉的不动。
 * - 拖来的资源只由已有歌曲卡片接住（不接未关联歌曲的卡片与资源当前所在的歌），调用 moveResource 挂过去。
 */
export function useFilterDrop(kind: "track" | "video", id: () => string) {
  const edit = useEditingStore(),
    ui = useEditingUi(),
    notify = useNotice();
  const highlighted = ref(false);
  watch([ui.dragged, ui.draggedVideos], ([facet, videos]) => {
    if (!facet && !videos.length) highlighted.value = false;
  });
  // 分类只能加到歌曲上，人声歌曲和资源上都可以改
  const acceptsFacet = (facet: string) =>
    !!vocalOfFacet(facet) || (kind === "track" && !!categoryOfFacet(facet));
  // 拖资源时只有已有歌曲卡片能接，且至少有一条资源目前不在该歌曲下
  const movableVideos = () => {
    if (kind !== "track") return [];
    const dragged = ui.draggedVideos.value;
    if (!dragged.length) return [];
    const data = edit.draft?.data;
    const targetId = id();
    if (!data || !data.songs.some((song) => song.id === targetId)) return [];
    return dragged.filter((videoId) => {
      const video = data.videos.find((item) => item.id === videoId);
      return !!video && video.songId !== targetId;
    });
  };
  function over(event: DragEvent) {
    if (!edit.active || edit.busy) return;
    if (acceptsFacet(ui.dragged.value)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      highlighted.value = true;
      return;
    }
    if (movableVideos().length) {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      highlighted.value = true;
    }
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
    const videoIds = movableVideos();
    highlighted.value = false;
    if (!edit.active || edit.busy) return;
    if (acceptsFacet(facet)) {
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
      return;
    }
    if (!videoIds.length) return;
    event.preventDefault();
    event.stopPropagation();
    ui.draggedVideos.value = [];
    const targetId = id();
    try {
      const moved = edit.change((next) => {
        let count = 0;
        let song: ReturnType<typeof moveResource> = null;
        for (const videoId of videoIds) {
          const current = next.data.videos.find((item) => item.id === videoId);
          if (!current || current.songId === targetId) continue;
          song = moveResource(next.data, videoId, targetId);
          count++;
        }
        return { count, song };
      });
      if (moved.count && moved.song) {
        notify(
          moved.count === 1
            ? "已移动到「" + moved.song.title + "」，请保存编辑。"
            : "已将 " +
                moved.count +
                " 个资源移动到「" +
                moved.song.title +
                "」，请保存编辑。",
        );
      }
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  }
  return { highlighted, over, leave, drop, dragged: ui.dragged };
}
