import { inject, provide, ref, shallowRef } from "vue";
import type { InjectionKey } from "vue";
import type { CatalogPick } from "@/domain/catalog/selection.ts";

export type EditPrompt =
  | { kind: "category" | "resource"; id: string }
  | { kind: "batch-categories"; picks: readonly CatalogPick[] }
  | { kind: "artists"; pinnedNames?: readonly string[] };

function controller() {
  const prompt = shallowRef<EditPrompt | null>(null);
  // 正在从侧栏拖的筛选项（分类或人声）
  const dragged = ref("");
  // 编辑模式下正在拖动的资源 id（单条或批量多选）
  const draggedVideos = shallowRef<readonly string[]>([]);
  // 刚合并的分类，侧栏已选的被合并分类要换成合并进去的那个
  const mergedCategory = shallowRef<{ source: string; target: string } | null>(
    null,
  );
  const selection = shallowRef<readonly CatalogPick[]>([]);
  // 当前筛选下列出的资源：拖人声到歌曲上时只改这些
  const visibleVideos = shallowRef<ReadonlySet<string> | null>(null);
  function show(value: EditPrompt) {
    prompt.value = value;
  }
  function close() {
    prompt.value = null;
  }
  return {
    prompt,
    dragged,
    draggedVideos,
    mergedCategory,
    selection,
    visibleVideos,
    show,
    close,
  };
}

const key: InjectionKey<ReturnType<typeof controller>> =
  Symbol("library editing UI");
export function provideEditingUi() {
  const ui = controller();
  provide(key, ui);
  return ui;
}
export function useEditingUi() {
  const ui = inject(key);
  if (!ui) throw new Error("缺少编辑交互上下文");
  return ui;
}
