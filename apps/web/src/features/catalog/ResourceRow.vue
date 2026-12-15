<script setup lang="ts">
import { computed } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import type { Resource } from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import { ktvEligible } from "@/domain/ktv/requests.ts";
import {
  distinctPartTitle,
  resourceDisplayTitle,
  resourceUnavailable,
  safeResourceUrl,
  videoShareText,
} from "@/domain/catalog/resources.ts";
import { openResource } from "@/services/browser/resource-actions.ts";
import BatchPickBox from "./BatchPickBox.vue";
import ResourceEditControls from "@/features/editing/ResourceEditControls.vue";
import { useFilterDrop } from "@/features/editing/use-filter-drop.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import { useEditingUi } from "@/features/editing/editing-ui.ts";
import { useCatalogStore } from "./catalog-store.ts";
import { uploaderFacet, vocalNames } from "@/domain/catalog/facets.ts";

const props = defineProps<{
  resource: Resource;
  preferred: boolean;
  // 未关联歌曲的资源自成一张卡片，只有它自己，偏好没有意义
  preferable?: boolean;
  trackId: string;
  preferenceBusy: boolean;
  batch?: {
    picks: ReadonlyMap<string, CatalogPick>;
    positions: ReadonlyMap<string, number>;
  };
  ktv?: { activeId: string };
  editing?: boolean;
}>();
const emit = defineEmits<{
  copy: [text: string, complete: boolean];
  unavailable: [];
  prefer: [];
  report: [];
  pick: [checked: boolean];
  queue: [];
}>();
const unavailable = computed(() => resourceUnavailable(props.resource));
const url = computed(() =>
  unavailable.value ? undefined : safeResourceUrl(props.resource.url),
);
const status = computed(() => "资源不可用");
const duration = computed(() => {
  const seconds = props.resource.durationSec;
  if (seconds === null) return "";
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
});
const edit = useEditingStore(),
  ui = useEditingUi();
// UP 主名字取侧栏的 UP 主筛选项（来自 UP 主表，没有记录时是「UID 编号」）
const uploader = computed(() =>
  props.resource.uploaderMid
    ? edit.index.facets.get(uploaderFacet(props.resource.uploaderMid))?.name
    : undefined,
);
const partTitle = computed(() => distinctPartTitle(props.resource));
const primaryTitle = computed(
  () => props.resource.title.trim() || partTitle.value,
);
const secondaryPart = computed(() =>
  props.resource.title.trim() ? partTitle.value : "",
);
const displayTitle = computed(() => resourceDisplayTitle(props.resource));
const metadata = computed(() =>
  [
    props.resource.page > 1 ? "P" + props.resource.page : "",
    duration.value,
    uploader.value ? "UP 主：" + uploader.value : "",
  ]
    .filter(Boolean)
    .join(" · "),
);
// 人声按 vocal 字段显示，未判断的不显示
const vocal = computed(() =>
  unavailable.value || props.resource.vocal === "unknown"
    ? []
    : [{ id: props.resource.vocal, name: vocalNames[props.resource.vocal] }],
);
const catalog = useCatalogStore();
const review = computed(
  () =>
    ({
      pending: "待入库",
      unreviewed: "未审核",
      rejected: "已排除",
      reviewed: "",
    })[props.resource.status],
);
const pick = computed(() => "video:" + props.resource.id);
const drop = useFilterDrop("video", () => props.resource.id);
const { highlighted } = drop;
const draggable = computed(() => Boolean(props.editing && !edit.busy));
const dragging = computed(() =>
  Boolean(props.editing && ui.draggedVideos.value.includes(props.resource.id)),
);
function dragStart(event: DragEvent) {
  if (!draggable.value || !event.dataTransfer) return;
  if (
    event.target instanceof Element &&
    event.target.closest("button, input, label, select, textarea")
  ) {
    event.preventDefault();
    return;
  }
  const selectedVideos = ui.selection.value
    .filter((item) => item.kind === "video")
    .map((item) => item.id);
  const ids = selectedVideos.includes(props.resource.id)
    ? selectedVideos
    : [props.resource.id];
  ui.dragged.value = "";
  ui.draggedVideos.value = ids;
  event.dataTransfer.setData("text/plain", ids.join(","));
  event.dataTransfer.effectAllowed = "move";
  const row = event.currentTarget as HTMLElement | null;
  if (!row) return;
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost
    .querySelectorAll(".video-edit-actions, .batch-pick")
    .forEach((element) => element.remove());
  if (ids.length > 1) {
    const badge = document.createElement("span");
    badge.className = "mini-tag";
    badge.textContent = ids.length + " 个资源";
    ghost.append(badge);
  }
  Object.assign(ghost.style, {
    position: "fixed",
    insetBlockStart: "-1000px",
    insetInlineStart: "0",
    boxSizing: "border-box",
    inlineSize: rect.width + "px",
    blockSize: rect.height + "px",
    border: "1px solid var(--field-line)",
    borderRadius: "var(--control-radius)",
    background: "var(--surface)",
    color: "var(--ink)",
    pointerEvents: "none",
  });
  document.body.append(ghost);
  event.dataTransfer.setDragImage(
    ghost,
    Math.max(0, Math.min(event.clientX - rect.left, rect.width)),
    Math.max(0, Math.min(event.clientY - rect.top, rect.height)),
  );
  setTimeout(() => ghost.remove());
}
function dragEnd() {
  ui.draggedVideos.value = [];
}
function copy() {
  if (url.value)
    emit("copy", videoShareText(displayTitle.value, url.value), true);
}
function chooseResource(event: MouseEvent) {
  if (
    !props.batch ||
    (!props.editing && unavailable.value) ||
    !(event.target instanceof Element) ||
    event.target.closest("a, button, input, label")
  )
    return;
  emit("pick", !props.batch.picks.has(pick.value));
}
</script>

<template>
  <div
    class="video-row"
    :class="{
      'resource-unavailable': unavailable,
      'batch-resource-row': batch,
      'batch-resource-selected': batch?.picks.has(pick),
      'video-edit-row': editing,
      'drag-over': editing && highlighted,
      'drag-source': dragging,
    }"
    :draggable="draggable || undefined"
    @click="chooseResource"
    @dragstart="dragStart"
    @dragend="dragEnd"
    @dragover="drop.over"
    @dragleave="drop.leave"
    @drop="drop.drop"
    :data-resource-id="resource.id"
    :data-drag-video="editing ? resource.id : undefined"
    :data-drop-video="editing ? resource.id : undefined"
  >
    <div class="video-info">
      <a
        v-if="url"
        class="resource-link"
        :href="url"
        target="_blank"
        rel="noreferrer"
        :draggable="editing ? false : undefined"
        :title="displayTitle"
        @click="openResource"
      >
        <strong class="resource-main">{{ primaryTitle }}</strong
        ><span v-if="secondaryPart" class="resource-part">{{
          secondaryPart
        }}</span>
      </a>
      <a
        v-else
        class="resource-link"
        aria-disabled="true"
        :draggable="editing ? false : undefined"
        :title="unavailable ? status : displayTitle"
        @click="unavailable && emit('unavailable')"
      >
        <strong class="resource-main">{{ primaryTitle }}</strong
        ><span v-if="secondaryPart" class="resource-part">{{
          secondaryPart
        }}</span>
      </a>
      <div class="video-meta">
        <span v-if="metadata" class="resource-meta-text">{{ metadata }}</span>
        <span class="video-tags">
          <span
            v-if="review"
            class="mini-tag review-badge"
            :data-review="resource.status"
            >{{ review }}</span
          >
          <span v-if="unavailable" class="video-resource-status"
            ><span class="mini-tag">{{ status }}</span></span
          >
        </span>
      </div>
    </div>
    <ResourceEditControls v-if="editing" :resource="resource" />
    <div v-else class="video-resource-actions">
      <span v-if="vocal.length" class="video-vocal-tags">
        <template v-for="(tag, index) in vocal" :key="tag.id"
          ><span v-if="index"> / </span
          ><span :class="'vocal-' + tag.id">{{ tag.name }}</span></template
        >
      </span>
      <button
        v-if="preferable !== false"
        type="button"
        class="resource-preference"
        :aria-pressed="preferred"
        :data-prefer-resource="resource.id"
        :data-prefer-track="trackId"
        :aria-label="preferred ? '取消偏好资源' : '设为偏好资源'"
        :title="preferred ? '取消偏好资源' : '设为偏好资源'"
        :disabled="preferenceBusy || (unavailable && !preferred)"
        @click="emit('prefer')"
      >
        <AtlasIcon name="star" />
      </button>
      <button
        v-if="ktv && !batch && ktvEligible(resource)"
        type="button"
        class="video-copy ktv-song-button"
        :data-ktv-video="resource.id"
        :aria-label="'点歌：' + displayTitle"
        :disabled="ktv.activeId === resource.id"
        title="点歌"
        @click="emit('queue')"
      >
        点歌
      </button>
      <button
        v-else-if="!ktv && url"
        type="button"
        class="video-copy"
        aria-label="复制视频完整分享文本"
        title="复制完整分享文本"
        @click="copy"
      >
        <AtlasIcon name="copy" />
      </button>
      <button
        v-if="catalog.online && !batch"
        type="button"
        class="video-copy report-button"
        :data-report-video="resource.id"
        aria-label="报错"
        title="报错：歌曲关联错误、链接失效或标签有误"
        @click="emit('report')"
      >
        <AtlasIcon name="flag" />
      </button>
    </div>
    <BatchPickBox
      v-if="batch"
      :label="'选择资源 ' + displayTitle"
      :id="resource.id"
      kind="video"
      :checked="batch.picks.has(pick)"
      :position="batch.positions.get(pick)"
      :disabled="unavailable && !editing"
      @check="(value) => emit('pick', value)"
    />
  </div>
</template>

<style scoped>
@layer components {
  .review-badge {
    color: var(--warning, #b26a00);
  }
  .review-badge[data-review="rejected"] {
    color: var(--danger);
  }
  .report-button {
    color: var(--muted);
  }
  .report-button:hover {
    color: var(--danger);
  }
  .video-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 9px 10px;
    border-radius: var(--control-radius);
  }
  .video-row:hover:not(.batch-resource-selected) {
    background: var(--surface);
  }
  .video-edit-row[draggable="true"] {
    cursor: grab;
  }
  .video-edit-row[draggable="true"]:active {
    cursor: grabbing;
  }
  .video-edit-row.drag-source {
    background: var(--subtle);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .video-edit-row.drag-source > * {
    opacity: 0.24;
  }
  .video-row.drag-over {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
    background: var(--accent-soft);
  }
  .batch-resource-row {
    padding-inline: 42px 30px;
    border-radius: 0;
  }
  .batch-resource-selected {
    background: var(--accent-soft);
  }
  .video-info {
    flex: 1;
    min-inline-size: 0;
  }
  .resource-link {
    display: flex;
    align-items: baseline;
    min-inline-size: 0;
    color: inherit;
    text-decoration: none;
  }
  .resource-main {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .resource-part {
    flex: 0 999999 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-weight: 400;
  }
  .resource-part::before {
    content: "·";
    margin-inline: 5px;
    color: var(--muted);
  }
  .video-edit-row .resource-link {
    display: block;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .video-edit-row :is(.resource-main, .resource-part) {
    white-space: normal;
    overflow: visible;
  }
  .resource-link[href]:hover {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .resource-link[href]:hover .resource-part {
    color: var(--accent);
  }
  .resource-unavailable .resource-link,
  .resource-unavailable .resource-part {
    color: var(--muted);
    text-decoration: line-through;
  }
  .video-meta,
  .video-tags,
  .video-resource-actions {
    display: flex;
    align-items: center;
    gap: 4px 7px;
    flex-wrap: wrap;
  }
  .video-meta {
    margin-block-start: 2px;
    gap: 4px 10px;
    font-size: var(--text-small);
  }
  .resource-meta-text {
    color: var(--muted);
  }
  .video-vocal-tags {
    padding-inline-end: 2px;
    white-space: nowrap;
    font-size: var(--text-small);
  }
  :is(.video-copy, .resource-preference) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding-inline: 6px;
    border-color: transparent;
    background: transparent;
    min-inline-size: 32px;
  }
  .resource-preference[aria-pressed="true"] {
    color: var(--accent);
  }
  .video-copy.ktv-song-button {
    min-block-size: 30px;
    padding-inline: 10px;
    color: var(--accent);
    background: var(--accent-soft);
    white-space: nowrap;
  }
  .video-copy.ktv-song-button:hover:not(:disabled) {
    color: var(--on-accent);
    background: var(--accent);
  }
  .video-resource-status {
    color: var(--warning);
  }

  .resource-preference[aria-pressed="true"] svg {
    fill: currentColor;
  }
  @media (max-width: 960px) {
    .video-row {
      gap: 8px;
    }
    .batch-resource-row {
      padding-inline: 34px 24px;
    }
    .video-resource-actions {
      justify-content: end;
      gap: 3px;
    }
    .video-vocal-tags {
      flex-basis: 100%;
      text-align: end;
    }
  }
}
</style>
