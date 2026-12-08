/**
 * 拖到一行上的落点：上沿 = 排在它前面，下沿 = 排在它后面（同一层），中间 = 放进它里面做下级
 */
export type DropPlace = "before" | "after" | "inside";

/**
 * 编辑模式下侧栏的操作（由 features/editing 提供，面板只负责转发事件）
 * - 分类可以拖动：落点见 DropPlace；放到分组空白处 = 顶层最后
 * - 分类和人声可以拖到歌曲 / 资源上（见 use-filter-drop.ts）
 */
export interface FilterPanelEditor {
  /** 正拖到这里时的落点（分组空白处是 "inside"），否则为空 */
  highlighted(key: string): DropPlace | "";
  draggable(id: string): boolean;
  start(event: DragEvent, id: string): void;
  finish(): void;
  /**
   * @param key 筛选项 id，或分组 key（拖到分组空白处）
   * @param place 拖到行上时的落点，由面板按指针位置算出
   */
  over(event: DragEvent, key: string, place?: DropPlace): void;
  leave(event: DragEvent, key: string): void;
  /** @param key 放到的那一行；为空表示放到顶层最后 */
  drop(event: DragEvent, key: string | null): void;
  editable(id: string): boolean;
  edit(id: string): void;
}
