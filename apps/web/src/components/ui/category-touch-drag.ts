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
 * 根据触点坐标与分类行矩形，只在容器可见区域内计算触屏拖动的落点：
 * - 被 overflow 裁掉（或仅露出不到一半）的上下行不作为落点，避免拖到列表外缓冲区时落进看不见的行
 * - 手指在列表上下边缘 48px 缓冲区内时，按夹紧到可见区域内的坐标落到最顶/最底可见行；
 *   只有列表真正滚到最后一行完全可见时，落到最后一行下方才归为顶层最后（key = "category"）
 * - 拖离列表容器超过缓冲区：返回 null，松手不改动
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

  const partiallyVisible = rows.filter(
    (row) =>
      Math.min(row.bottom, container.bottom) > Math.max(row.top, container.top),
  );
  const clearlyVisible = partiallyVisible.filter((row) => {
    const visibleHeight =
      Math.min(row.bottom, container.bottom) - Math.max(row.top, container.top);
    return visibleHeight >= Math.min(row.height * 0.5, 14);
  });
  const visibleRows = clearlyVisible.length ? clearlyVisible : partiallyVisible;
  if (!visibleRows.length) return null;

  const hitY = Math.max(container.top, Math.min(container.bottom, clientY));

  for (const row of visibleRows) {
    if (hitY >= row.top && hitY <= row.bottom) {
      return {
        key: row.id,
        place: computeDropPlace(
          hitY,
          row.top,
          row.height,
          row.hasExpandedChildren,
        ),
      };
    }
  }

  const firstVisible = visibleRows[0]!;
  if (hitY < firstVisible.top) return { key: firstVisible.id, place: "before" };

  const lastVisible = visibleRows[visibleRows.length - 1]!;
  if (hitY > lastVisible.bottom) {
    const trueLast = rows[rows.length - 1]!;
    const trueLastVisible =
      lastVisible.id === trueLast.id && trueLast.bottom <= container.bottom + 1;
    if (trueLastVisible) return { key: "category", place: "inside" };
    return {
      key: lastVisible.id,
      place: lastVisible.hasExpandedChildren ? "inside" : "after",
    };
  }

  // 落在相邻两行的 1px 间距里：归入更近的一行
  for (let i = 0; i < visibleRows.length - 1; i++) {
    const above = visibleRows[i]!;
    const below = visibleRows[i + 1]!;
    if (hitY > above.bottom && hitY < below.top) {
      return hitY - above.bottom <= below.top - hitY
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
