<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from "vue";
import SongEntryPanel from "../features/entry/SongEntryPanel.vue";
import SourceImportPanel from "../features/imports/SourceImportPanel.vue";
import ResourceReviewPanel from "../features/imports/ResourceReviewPanel.vue";
import { useResourceReviews } from "../features/imports/use-resource-reviews.ts";
import SchedulesPanel from "../features/schedules/SchedulesPanel.vue";
import { useTaskQueues } from "../features/tasks/use-task-queues.ts";
import { useCatalogStore } from "../features/catalog/catalog-store.ts";
import ResourceWorkspace from "../features/tasks/ResourceWorkspace.vue";
import { taskSections as sections } from "../features/tasks/task-history.ts";
import type { TaskSection } from "../features/tasks/task-history.ts";

const props = defineProps<{ active: boolean; current: TaskSection }>();
const emit = defineEmits<{
  review: [];
  libraryChanged: [];
  select: [section: TaskSection];
}>();
const catalog = useCatalogStore();
const tabs = useTemplateRef("tabs");
const queues = useTaskQueues(
  () => props.active && props.current === "resources",
);
const reviews = useResourceReviews(
  () => props.active,
  () => props.current === "import",
  () => emit("libraryChanged"),
);
const { state: reviewState } = reviews;

function revealTab() {
  void nextTick(() => {
    const list = tabs.value,
      button = list?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!list || !button) return;
    button.focus({ preventScroll: true });
    const row = list.getBoundingClientRect(),
      tab = button.getBoundingClientRect();
    if (tab.left < row.left) list.scrollLeft += tab.left - row.left;
    else if (tab.right > row.right) list.scrollLeft += tab.right - row.right;
  });
}
function onKey(event: KeyboardEvent) {
  const index = sections.findIndex((item) => item.id === props.current),
    total = sections.length;
  const next =
    event.key === "ArrowLeft"
      ? (index + total - 1) % total
      : event.key === "ArrowRight"
        ? (index + 1) % total
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? total - 1
            : -1;
  const section = sections[next];
  if (!section) return;
  event.preventDefault();
  emit("select", section.id);
}
watch(() => props.current, revealTab);
</script>

<template>
  <main class="resource-search-page atlas-frame" aria-label="任务">
    <header class="resource-page-heading">
      <h1>任务中心</h1>
      <span class="entry-library-total"
        >曲库共 {{ catalog.snapshot.tracks.length.toLocaleString("zh-CN") }} 首
        ·
        {{ catalog.snapshot.videos.length.toLocaleString("zh-CN") }}
        个资源</span
      >
    </header>
    <div
      ref="tabs"
      class="task-page-nav"
      role="tablist"
      aria-label="任务分区"
      @keydown="onKey"
    >
      <button
        v-for="section in sections"
        :id="'task-tab-' + section.id"
        :key="section.id"
        :data-task-tab="section.id"
        type="button"
        role="tab"
        :aria-selected="current === section.id"
        :aria-controls="'task-section-' + section.id"
        :tabindex="current === section.id ? 0 : -1"
        @click="emit('select', section.id)"
      >
        {{ section.label
        }}<span
          v-if="section.id === 'import' && reviewState.total"
          id="task-review-count"
          class="task-review-count"
          aria-hidden="true"
          >({{ reviewState.total }})</span
        >
      </button>
    </div>
    <section
      id="task-section-resources"
      class="task-tab-panel"
      role="tabpanel"
      aria-labelledby="task-tab-resources"
      :hidden="current !== 'resources'"
    >
      <ResourceWorkspace
        :active="active && current === 'resources'"
        :queues="queues"
      />
    </section>
    <section
      id="task-section-add"
      class="task-tab-panel"
      role="tabpanel"
      aria-labelledby="task-tab-add"
      :hidden="current !== 'add'"
    >
      <SongEntryPanel
        :active="active"
        :visible="active && current === 'add'"
        @review="emit('review')"
      />
    </section>
    <section
      id="task-section-import"
      class="task-tab-panel"
      role="tabpanel"
      aria-labelledby="task-tab-import"
      :hidden="current !== 'import'"
    >
      <SourceImportPanel :start="queues.startSource" />
      <ResourceReviewPanel :reviews="reviews" />
    </section>
    <section
      id="task-section-schedules"
      class="task-tab-panel"
      role="tabpanel"
      aria-labelledby="task-tab-schedules"
      :hidden="current !== 'schedules'"
    >
      <SchedulesPanel :active="active && current === 'schedules'" />
    </section>
  </main>
</template>

<style scoped>
@layer components {
  .resource-search-page {
    padding-block: 20px 56px;
  }
  .resource-page-heading {
    display: flex;
    justify-content: space-between;
    align-items: end;
    flex-wrap: wrap;
    gap: 12px;
    margin-block-end: 16px;
  }
  .resource-page-heading h1 {
    font-size: 1.375rem;
    line-height: 1.25;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .entry-library-total {
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface);
    color: var(--secondary);
    font-size: var(--text-small);
    font-weight: 500;
  }
  .task-page-nav {
    display: flex;
    align-items: stretch;
    overflow-x: auto;
    gap: 4px;
    border-block-end: 1px solid var(--line);
    scrollbar-width: none;
  }
  .task-page-nav button {
    position: relative;
    flex: none;
    border: none;
    background: transparent;
    border-radius: 0;
    padding: 10px 16px;
    white-space: nowrap;
    font-size: var(--text-body);
  }
  .task-page-nav button:focus-visible {
    outline-offset: -3px;
  }
  .task-page-nav button[aria-selected="true"] {
    color: var(--accent);
    font-weight: 600;
  }
  .task-page-nav button[aria-selected="true"]::after {
    content: "";
    position: absolute;
    inset: auto 12px 0;
    border-block-end: 2px solid currentColor;
  }
  .task-tab-panel {
    margin-block-start: 20px;
    min-inline-size: 0;
  }
  .task-review-count {
    margin-inline-start: 6px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  [aria-selected="true"] > .task-review-count {
    color: var(--accent);
  }
  @media (max-width: 960px) {
    .resource-search-page {
      padding-block: 12px 44px;
    }
  }
}
</style>
