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
  /** 是否允许在面板内拖动调整分类位置（受信任账号的分类） */
  movable(id: string): boolean;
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
  /** 触屏长按开始拖动分类；不允许时返回 false */
  beginTouchDrag(id: string): boolean;
  /** 触屏拖动中更新落点；key 为 null 表示清除高亮 */
  moveOver(key: string | null, place?: DropPlace): boolean;
  /** 触屏松手提交当前落点，返回实际提交的落点（未提交返回 null） */
  commitTouchDrag(): { key: string; place: DropPlace } | null;
  editable(id: string): boolean;
  edit(id: string): void;
}
