import { nextTick, onBeforeUnmount, shallowRef } from "vue";

interface Drop {
  readonly id: string;
  readonly after: boolean;
  readonly style: Record<string, string>;
}

export function useFavoriteDrag(
  dropItem: (id: string, target: string, after: boolean) => void,
) {
  const target = shallowRef<Drop | null>(null);
  const lifted = shallowRef("");
  let cancel: (() => void) | undefined;
  onBeforeUnmount(() => cancel?.());

  function start(event: PointerEvent, list: HTMLElement | null, id: string) {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !list ||
      !(event.currentTarget instanceof HTMLButtonElement) ||
      event.currentTarget.disabled ||
      cancel
    )
      return;
    const handle = event.currentTarget;
    const candidateRow = handle.closest<HTMLElement>("[data-track-id]");
    if (!candidateRow) return;
    const row: HTMLElement = candidateRow,
      container: HTMLElement = list;
    const pointer = event.pointerId;
    const firstY = event.clientY,
      initialScroll = window.scrollY;
    let y = firstY,
      lastFrame = performance.now(),
      frame = 0;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(pointer);
    const motion = !window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches;

    function tick(now: number) {
      const edge = 72;
      const ratio =
        y < edge
          ? (y - edge) / edge
          : y > innerHeight - edge
            ? (y - innerHeight + edge) / edge
            : 0;
      if (ratio)
        window.scrollBy(
          0,
          Math.max(-24, Math.min(24, ratio * (now - lastFrame))),
        );
      lastFrame = now;
      row.style.translate =
        "0 " + (y - firstY + window.scrollY - initialScroll) + "px";
      const listRect = container.getBoundingClientRect();
      const siblings = [
        ...container.querySelectorAll<HTMLElement>(":scope > [data-track-id]"),
      ];
      const source = siblings.indexOf(row);
      const peers = siblings.filter((item) => item !== row);
      const offset = y - listRect.top;
      const next = peers.find(
        (item) => offset < item.offsetTop + item.offsetHeight / 2,
      );
      const previous = next ? peers[peers.indexOf(next) - 1] : peers.at(-1);
      const candidate = next ?? previous;
      const noChange =
        (next && next === siblings[source + 1]) ||
        (!next && source === siblings.length - 1);
      const candidateId = candidate?.dataset.trackId;
      const line =
        next?.getBoundingClientRect().top ??
        previous?.getBoundingClientRect().bottom;
      target.value =
        !candidateId || line === undefined || noChange
          ? null
          : {
              id: candidateId,
              after: !next,
              style: {
                "--drop-x": listRect.left + "px",
                "--drop-y": line + "px",
                "--drop-width": listRect.width + "px",
              },
            };
      frame = requestAnimationFrame(tick);
    }

    function move(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== pointer) return;
      y = pointerEvent.clientY;
      if (lifted.value || Math.abs(y - firstY) <= 5) return;
      lifted.value = id;
      frame = requestAnimationFrame(tick);
    }

    function finish(commit: boolean) {
      cancelAnimationFrame(frame);
      const drop = target.value,
        wasLifted = lifted.value === id;
      const releaseTop = row.getBoundingClientRect().top;
      lifted.value = "";
      target.value = null;
      cancel = undefined;
      row.style.translate = "";
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", release);
      handle.removeEventListener("pointercancel", lose);
      handle.removeEventListener("lostpointercapture", lose);
      window.removeEventListener("keydown", escape);
      if (handle.hasPointerCapture(pointer))
        handle.releasePointerCapture(pointer);
      if (commit && drop) dropItem(id, drop.id, drop.after);
      if (wasLifted)
        void nextTick(() => {
          if (!row.isConnected) return;
          handle.focus({ preventScroll: true });
          if (
            motion &&
            Math.abs(releaseTop - row.getBoundingClientRect().top) > 0.5
          ) {
            row.animate(
              [
                {
                  translate:
                    "0 " +
                    (releaseTop - row.getBoundingClientRect().top) +
                    "px",
                },
                { translate: "0 0" },
              ],
              { duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" },
            );
          }
        });
    }
    function release(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId === pointer) finish(true);
    }
    function lose(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId === pointer) finish(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    }
    cancel = () => finish(false);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", release);
    handle.addEventListener("pointercancel", lose);
    handle.addEventListener("lostpointercapture", lose);
    window.addEventListener("keydown", escape);
  }

  return { target, lifted, start, cancel: () => cancel?.() };
}
