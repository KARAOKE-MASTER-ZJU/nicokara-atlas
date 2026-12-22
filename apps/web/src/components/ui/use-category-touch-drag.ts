import { onBeforeUnmount, ref, type Ref } from "vue";
import type { FilterOption } from "@/domain/catalog/facets.ts";
import type { FilterPanelEditor } from "./filter-panel-editor.ts";
import {
  LONG_PRESS_MS,
  computeAutoScrollDelta,
  exceededTouchCancelDistance,
  resolveTouchDropTarget,
  type CategoryRowBox,
} from "./category-touch-drag.ts";

interface Options {
  optionsEl: () => HTMLElement | null;
  editor: () => FilterPanelEditor | undefined;
  selected: () => ReadonlySet<string>;
  draggingId: Ref<string>;
  onExpand: (id: string) => void;
}

function createTouchGhost(row: HTMLElement, checked: boolean) {
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost
    .querySelectorAll(
      ".tree-guide, .branch-toggle, .branch-spacer, .row-exclude, .row-edit, .collapsed-dot, .collapsed-exclude",
    )
    .forEach((element) => element.remove());
  const checkbox = ghost.querySelector("input");
  if (checkbox) checkbox.checked = checked;
  ghost.className = "filter-row";
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    top: rect.top + "px",
    left: rect.left + "px",
    zIndex: "9999",
    pointerEvents: "none",
    boxSizing: "border-box",
    inlineSize: rect.width + "px",
    blockSize: rect.height + "px",
    paddingInline: "8px",
    border: "1px solid var(--accent-border)",
    borderRadius: "var(--control-radius)",
    background: "var(--surface)",
    color: "var(--ink)",
    fontWeight: "500",
    boxShadow: "0 8px 20px rgb(16 24 40 / 0.14)",
    opacity: "0.5",
  });
  document.body.append(ghost);
  return { ghost, topOffset: rect.top };
}

function readCategoryRows(container: HTMLElement): CategoryRowBox[] {
  const elements = container.querySelectorAll<HTMLElement>(
    '[data-filter-group="category"] .filter-row[data-filter-option]',
  );
  const rows: CategoryRowBox[] = [];
  for (const el of elements) {
    const id = el.dataset.filterOption;
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    rows.push({
      id,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      hasExpandedChildren: el.dataset.expanded === "true",
    });
  }
  return rows;
}

/**
 * 触屏分类长按拖动：
 * - 等待期内手指移动超过阈值或容器开始滚动，立即放弃长按并交还原生滚动；
 * - 满 350ms 后激活拖动，通过 non-passive touchmove 接管手势，显示浮层拖影、复用现有落点高亮、并在靠近列表上下沿时自动滚动；
 * - 直接点复选框、展开箭头、铅笔编辑或短按都不受影响。
 */
export function useCategoryTouchDrag(opts: Options) {
  // 正在进行触屏等待或拖动的分类 id；期间禁用该行原生 draggable，防止浏览器自带长按拖动抢占
  const touchedId = ref("");
  let cancelActive: (() => void) | undefined;
  let clearClickBlock: (() => void) | undefined;

  onBeforeUnmount(() => {
    cancelActive?.();
    clearClickBlock?.();
  });

  function suppressNextClick(container: HTMLElement) {
    clearClickBlock?.();
    const block = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    };
    const timer = window.setTimeout(() => cleanup(), 400);
    const cleanup = () => {
      window.clearTimeout(timer);
      container.removeEventListener("click", block, true);
      clearClickBlock = undefined;
    };
    container.addEventListener("click", block, true);
    clearClickBlock = cleanup;
  }

  function start(event: TouchEvent, label: FilterOption) {
    const editor = opts.editor();
    const container = opts.optionsEl();
    if (
      !editor?.movable(label.id) ||
      !container ||
      cancelActive ||
      event.touches.length !== 1 ||
      event.target instanceof HTMLInputElement
    )
      return;
    const optionEl = event.currentTarget as HTMLElement;
    const row = optionEl.closest<HTMLElement>(".filter-row");
    if (!row) return;

    // 同步关闭原生 draggable 并记入响应状态，防止重渲染时写回或被短长按提前触发 dragstart
    const prevDraggable = optionEl.draggable;
    optionEl.draggable = false;
    touchedId.value = label.id;

    const first = event.touches[0]!;
    const touchId = first.identifier;
    const startX = first.clientX;
    const startY = first.clientY;
    let x = startX;
    let y = startY;
    let active = false;
    let ghost: HTMLElement | null = null;
    let grabOffsetY = 0;
    let frame = 0;
    let lastFrame = 0;

    function updateTarget() {
      const currentEditor = opts.editor();
      if (!currentEditor || !container) return;
      const rect = container.getBoundingClientRect();
      const hit = resolveTouchDropTarget(
        x,
        y,
        rect,
        readCategoryRows(container),
      );
      currentEditor.moveOver(hit?.key ?? null, hit?.place);
    }

    function tick(now: number) {
      if (!active || !container) return;
      const rect = container.getBoundingClientRect();
      const delta = computeAutoScrollDelta(
        y,
        rect.top,
        rect.bottom,
        now - lastFrame,
      );
      lastFrame = now;
      if (delta !== 0) {
        const before = container.scrollTop;
        container.scrollTop += delta;
        if (container.scrollTop !== before) updateTarget();
      }
      frame = requestAnimationFrame(tick);
    }

    function activate() {
      timer = 0;
      const currentEditor = opts.editor();
      if (!currentEditor?.beginTouchDrag(label.id) || !row || !container) {
        finish(false);
        return;
      }
      active = true;
      container.removeEventListener("scroll", onPendingScroll);
      opts.draggingId.value = label.id;
      try {
        navigator.vibrate?.(15);
      } catch {
        // 部分浏览器限制震动接口，忽略即可
      }
      const created = createTouchGhost(row, opts.selected().has(label.id));
      ghost = created.ghost;
      grabOffsetY = y - created.topOffset;
      updateTarget();
      lastFrame = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function onPendingScroll() {
      if (!active) finish(false);
    }

    function findTouch(list: TouchList) {
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.identifier === touchId) return list[i]!;
      }
      return null;
    }

    function onMove(moveEvent: TouchEvent) {
      if (moveEvent.touches.length > 1) {
        finish(false);
        return;
      }
      const touch = findTouch(moveEvent.touches);
      if (!touch) return;
      x = touch.clientX;
      y = touch.clientY;
      if (!active) {
        if (exceededTouchCancelDistance(startX, startY, x, y)) finish(false);
        return;
      }
      if (moveEvent.cancelable) moveEvent.preventDefault();
      if (ghost) ghost.style.top = y - grabOffsetY + "px";
      updateTarget();
    }

    function onEnd(endEvent: TouchEvent) {
      if (!findTouch(endEvent.changedTouches)) return;
      if (active) {
        if (endEvent.cancelable) endEvent.preventDefault();
        if (container) suppressNextClick(container);
      }
      finish(active);
    }

    function onCancel() {
      finish(false);
    }

    function onContextMenu(menuEvent: Event) {
      menuEvent.preventDefault();
    }

    function onDragStart(dragEvent: DragEvent) {
      dragEvent.preventDefault();
      dragEvent.stopImmediatePropagation();
    }

    function onKeydown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        finish(false);
      }
    }

    function finish(commit: boolean) {
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      cancelAnimationFrame(frame);
      frame = 0;
      ghost?.remove();
      ghost = null;
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onCancel);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("keydown", onKeydown);
      container?.removeEventListener("scroll", onPendingScroll);
      optionEl.draggable = prevDraggable;
      if (touchedId.value === label.id) touchedId.value = "";
      cancelActive = undefined;

      if (!active) return;
      active = false;
      opts.draggingId.value = "";
      const currentEditor = opts.editor();
      if (!currentEditor) return;
      if (commit) {
        const committed = currentEditor.commitTouchDrag();
        if (
          committed &&
          committed.place === "inside" &&
          committed.key !== "category"
        )
          opts.onExpand(committed.key);
      } else {
        currentEditor.finish();
      }
    }

    let timer = window.setTimeout(activate, LONG_PRESS_MS);
    cancelActive = () => finish(false);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: false });
    window.addEventListener("touchcancel", onCancel);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("keydown", onKeydown);
    container.addEventListener("scroll", onPendingScroll, { passive: true });
  }

  return {
    start,
    cancel: () => cancelActive?.(),
    isTouching: (id: string) => touchedId.value === id,
    isInteracting: () => Boolean(touchedId.value),
  };
}
