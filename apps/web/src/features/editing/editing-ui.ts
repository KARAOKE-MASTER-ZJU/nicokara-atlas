import { inject, provide, ref, shallowRef } from "vue";
import type { InjectionKey } from "vue";
import type { SidebarScope } from "../../domain/catalog/model.ts";
import type { CatalogPick } from "../../domain/catalog/selection.ts";

export type EditPrompt =
  | { kind: "tag" | "resource"; id: string }
  | { kind: "group"; scope: SidebarScope; name: string }
  | { kind: "batch-tags"; picks: readonly CatalogPick[] };

function controller() {
  const prompt = shallowRef<EditPrompt | null>(null);
  const draggedTag = ref("");
  const mergedTag = shallowRef<{ source: string; target: string } | null>(null);
  const selection = shallowRef<readonly CatalogPick[]>([]);
  function show(value: EditPrompt) {
    prompt.value = value;
  }
  function close() {
    prompt.value = null;
  }
  return { prompt, draggedTag, mergedTag, selection, show, close };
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
