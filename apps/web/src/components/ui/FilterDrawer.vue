<script setup lang="ts">
import { onBeforeUnmount, useTemplateRef, watch } from "vue";
import AtlasIcon from "./AtlasIcon.vue";

const props = withDefaults(
  defineProps<{
    enabled: boolean;
    resultCount: number;
    drawerId?: string;
    title?: string;
  }>(),
  {
    drawerId: "filter-drawer",
    title: "曲库筛选",
  },
);
const emit = defineEmits<{ expanded: [open: boolean]; clear: [] }>();
const dialog = useTemplateRef("dialog");
const scroller = useTemplateRef("scroller");
const sheet = useTemplateRef("sheet");
const panelHost = useTemplateRef("panelHost");
let observer: IntersectionObserver | undefined;
let entered = false;
let closing = false;
let pressedOutside = false;
let trigger: HTMLElement | undefined;

function updateBackdrop() {
  const layer = dialog.value,
    scroll = scroller.value,
    pane = sheet.value;
  if (
    !layer ||
    !scroll ||
    !pane ||
    CSS.supports(
      "(animation-timeline: scroll()) and (timeline-scope: --drawer-scroll)",
    )
  )
    return;
  layer.style.setProperty(
    "--drawer-backdrop",
    String(Math.max(0, 1 - scroll.scrollLeft / pane.offsetWidth)),
  );
}

async function open(invoker?: HTMLElement) {
  const layer = dialog.value,
    scroll = scroller.value,
    pane = sheet.value;
  if (!props.enabled || !layer || !scroll || !pane || layer.open) return;
  trigger = invoker;
  entered = closing = pressedOutside = false;
  layer.showModal();
  emit("expanded", true);
  if (!CSS.supports("scroll-initial-target: nearest")) {
    scroll.scrollTo({ left: pane.offsetWidth, behavior: "instant" });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }
  if (!layer.open || closing) return;
  scroll.scrollTo({ left: 0, behavior: "auto" });
  updateBackdrop();
  entered = pane.getBoundingClientRect().left >= -1;
  observer = new IntersectionObserver(
    (entries) => {
      const ratio = entries.at(-1)?.intersectionRatio ?? 0;
      if (ratio > 0.01) entered = true;
      else if (layer.open && (entered || closing)) layer.close();
    },
    { root: scroll, threshold: [0.01] },
  );
  observer.observe(pane);
}

function close() {
  const layer = dialog.value,
    scroll = scroller.value,
    pane = sheet.value;
  if (!layer?.open || !scroll || !pane) return;
  closing = true;
  if (!observer || scroll.scrollLeft >= pane.offsetWidth - 1) layer.close();
  else scroll.scrollTo({ left: pane.offsetWidth, behavior: "auto" });
}

function onClose() {
  observer?.disconnect();
  observer = undefined;
  emit("expanded", false);
  if (props.enabled && trigger?.isConnected)
    trigger.focus({ preventScroll: true });
  trigger = undefined;
}
function outside(event: Event) {
  return !!sheet.value && !event.composedPath().includes(sheet.value);
}

watch(
  () => props.enabled,
  (enabled) => {
    if (!enabled && dialog.value?.open) dialog.value.close();
  },
);
onBeforeUnmount(() => observer?.disconnect());

defineExpose({ panelHost, open });
</script>

<template>
  <dialog
    :id="drawerId"
    ref="dialog"
    class="filter-drawer"
    :aria-labelledby="drawerId + '-title'"
    @cancel.prevent="close"
    @close="onClose"
    @pointerdown="pressedOutside = outside($event)"
    @click="pressedOutside && outside($event) && close()"
  >
    <div
      ref="scroller"
      class="filter-drawer-scroll"
      @scroll.passive="updateBackdrop"
    >
      <div ref="sheet" class="filter-drawer-sheet">
        <header>
          <h2 :id="drawerId + '-title'">{{ title }}</h2>
          <button
            type="button"
            class="icon-button"
            data-close-filters
            aria-label="关闭筛选"
            autofocus
            @click="close"
          >
            <AtlasIcon name="close" />
          </button>
        </header>
        <div ref="panelHost" class="drawer-content"></div>
        <footer>
          <button type="button" data-drawer-reset @click="emit('clear')">
            重置
          </button>
          <button
            type="button"
            class="primary-button drawer-results"
            data-drawer-results
            @click="close"
          >
            查看 {{ resultCount.toLocaleString("zh-CN") }} 首歌曲
          </button>
        </footer>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
@layer components {
  @property --drawer-backdrop {
    syntax: "<number>";
    inherits: true;
    initial-value: 0;
  }
  .filter-drawer {
    --drawer-backdrop: 0;
    inline-size: 100%;
    block-size: 100%;
    max-inline-size: none;
    max-block-size: none;
    position: fixed;
    inset: 0;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    overflow: hidden;
  }
  .filter-drawer::backdrop {
    background: var(--backdrop);
    opacity: calc(var(--drawer-backdrop) * var(--drawer-overlay-opacity));
    overflow: hidden;
    overscroll-behavior: contain;
  }
  .filter-drawer-scroll {
    display: grid;
    grid-template-columns: min(320px, 84dvw, 100dvw - 24px) 100%;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior: none;
    scrollbar-width: none;
    scroll-snap-type: x mandatory;
  }
  .filter-drawer-scroll::after {
    content: "";
    scroll-snap-align: end;
    scroll-initial-target: nearest;
  }
  .filter-drawer-sheet {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    block-size: 100svh;
    min-inline-size: 0;
    background: var(--surface);
    box-shadow: 4px 0 24px rgb(15 23 42 / 0.16);
    scroll-snap-align: start;
  }
  .filter-drawer-sheet > :is(header, footer) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 14px 16px 10px;
  }
  .filter-drawer-sheet > header {
    border-block-end: 1px solid var(--line);
  }
  .filter-drawer-sheet > footer {
    gap: 10px;
    border-block-start: 1px solid var(--line);
    padding: 12px 16px max(12px, env(safe-area-inset-bottom));
  }
  .filter-drawer-sheet > footer > button {
    min-block-size: 40px;
  }
  .filter-drawer:modal {
    overscroll-behavior: contain;
  }
  :global(html:has(.filter-drawer[open])) {
    overflow: hidden;
  }
  .drawer-content {
    min-block-size: 0;
    min-inline-size: 0;
  }
  .drawer-results {
    flex: 1;
  }

  @media (prefers-reduced-motion: no-preference) {
    .filter-drawer-scroll {
      scroll-behavior: smooth;
    }
  }
  @supports (animation-timeline: scroll()) and (timeline-scope: --drawer-scroll) {
    .filter-drawer {
      timeline-scope: --drawer-scroll;
      animation: atlas-drawer-fade linear both;
      animation-timeline: --drawer-scroll;
    }
    .filter-drawer-scroll {
      scroll-timeline: --drawer-scroll x;
    }
    @keyframes atlas-drawer-fade {
      from {
        --drawer-backdrop: 1;
      }
      to {
        --drawer-backdrop: 0;
      }
    }
  }
}
</style>
