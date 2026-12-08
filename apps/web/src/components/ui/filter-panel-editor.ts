/**
 * 编辑模式下侧栏的操作（由 features/editing 提供，面板只负责转发事件）
 * - 分类可以拖动排序：放到某一行上 = 和它同一个上级、排在它前面；放到空白处 = 顶层最后
 * - 分类和人声可以拖到歌曲 / 资源上（见 use-filter-drop.ts）
 */
export interface FilterPanelEditor {
  highlighted(key: string): boolean;
  draggable(id: string): boolean;
  start(event: DragEvent, id: string): void;
  finish(): void;
  // key：筛选项 id，或分组 key（拖到分组空白处）
  over(event: DragEvent, key: string): void;
  leave(event: DragEvent, key: string): void;
  // before：放到这一行前面；为空表示放到顶层最后
  drop(event: DragEvent, before: string | null): void;
  editable(id: string): boolean;
  edit(id: string): void;
}
