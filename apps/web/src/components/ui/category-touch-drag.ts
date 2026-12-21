import type { DropPlace } from "./filter-panel-editor.ts";

/** 触屏长按进入拖动的等待时间（毫秒） */
export const LONG_PRESS_MS = 350;
/** 长按触发前允许的手指抖动距离（像素）；超过即视为滚动并取消长按 */
export const TOUCH_CANCEL_DISTANCE = 8;
/** 拖动时在列表容器外侧仍接受落点的缓冲距离（像素） */
export const DROP_ZONE_MARGIN = 48;

export interface RectBox {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly height: number;
}

export interface CategoryRowBox {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly hasExpandedChildren: boolean;
}

export interface TouchDropTarget {
  readonly key: string;
  readonly place: DropPlace;
}

/**
 * 拖到一行上时按指针高度算落点：上 1/4 排在前面，下 1/4 排在后面，中间放进去；
 * 展开着的上级下沿紧挨着它的第一个下级，那里也算放进去。
 */
export function computeDropPlace(
  clientY: number,
  top: number,
  height: number,
  hasExpandedChildren: boolean,
): DropPlace {
  const y = height > 0 ? (clientY - top) / height : 0.5;
  if (y < 0.25) return "before";
  if (y > 0.75 && !hasExpandedChildren) return "after";
  return "inside";
}

/** 长按等待期间手指移动距离是否超过阈值（超过则交给原生滚动） */
export function exceededTouchCancelDistance(
  startX: number,
  startY: number,
  x: number,
  y: number,
  threshold = TOUCH_CANCEL_DISTANCE,
): boolean {
  return Math.hypot(x - startX, y - startY) > threshold;
}

/**
 * 根据触点坐标与当前可见分类行的矩形，计算触屏拖动的落点：
 * - 落在某一行内：按行内比例返回 before / inside / after
 * - 落在两行之间 1px 缝隙：贴近哪一行就归哪一行
 * - 落在第一行上方（仍在列表缓冲区内）：排到第一行前面
 * - 落在最后一行下方（尾部空白区或底边缓冲区）：放到顶层最后（key = "category"）
 * - 拖离列表容器过远：返回 null，松手不改动
 */
export function resolveTouchDropTarget(
  clientX: number,
  clientY: number,
  container: RectBox,
  rows: readonly CategoryRowBox[],
): TouchDropTarget | null {
  if (!rows.length) return null;
  if (
    clientX < container.left - DROP_ZONE_MARGIN ||
    clientX > container.right + DROP_ZONE_MARGIN ||
    clientY < container.top - DROP_ZONE_MARGIN ||
    clientY > container.bottom + DROP_ZONE_MARGIN
  )
    return null;

  for (const row of rows) {
    if (clientY >= row.top && clientY <= row.bottom) {
      return {
        key: row.id,
        place: computeDropPlace(
          clientY,
          row.top,
          row.height,
          row.hasExpandedChildren,
        ),
      };
    }
  }

  const first = rows[0]!;
  if (clientY < first.top) return { key: first.id, place: "before" };

  const last = rows[rows.length - 1]!;
  if (clientY > last.bottom) return { key: "category", place: "inside" };

  // 落在相邻两行的 1px 间距里：归入更近的一行
  for (let i = 0; i < rows.length - 1; i++) {
    const above = rows[i]!;
    const below = rows[i + 1]!;
    if (clientY > above.bottom && clientY < below.top) {
      return clientY - above.bottom <= below.top - clientY
        ? {
            key: above.id,
            place: above.hasExpandedChildren ? "inside" : "after",
          }
        : { key: below.id, place: "before" };
    }
  }

  return null;
}

/**
 * 拖动时触点靠近列表上下边缘的自动滚动增量（像素）。
 * 在中间安全区内返回 0；贴近上下边缘时按深入程度线性加速，并限制单帧步长。
 */
export function computeAutoScrollDelta(
  clientY: number,
  containerTop: number,
  containerBottom: number,
  elapsedMs: number,
): number {
  const height = containerBottom - containerTop;
  if (height <= 0 || elapsedMs <= 0) return 0;
  const dt = Math.min(elapsedMs, 50);
  const edge = Math.min(48, Math.max(28, height * 0.22));
  if (clientY < containerTop + edge) {
    const depth = Math.min(1.25, (containerTop + edge - clientY) / edge);
    return -Math.min(20, depth * 0.42 * dt);
  }
  if (clientY > containerBottom - edge) {
    const depth = Math.min(1.25, (clientY - (containerBottom - edge)) / edge);
    return Math.min(20, depth * 0.42 * dt);
  }
  return 0;
}
