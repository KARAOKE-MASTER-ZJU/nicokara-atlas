<script setup lang="ts">
import { computed } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import type { Resource, Tag } from "@/domain/catalog/model.ts";
import type { CatalogPick } from "@/domain/catalog/selection.ts";
import { ktvEligible } from "@/domain/ktv/requests.ts";
import {
  resourceUnavailable,
  safeResourceUrl,
  videoShareText,
} from "@/domain/catalog/resources.ts";
import { openResource } from "@/services/browser/resource-actions.ts";
import BatchPickBox from "./BatchPickBox.vue";
import ResourceEditControls from "@/features/editing/ResourceEditControls.vue";
import { useTagDrop } from "@/features/editing/use-tag-drop.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import { useCatalogStore } from "./catalog-store.ts";
import { useSubmissionStore } from "@/features/submissions/submission-store.ts";
import { isDerivedTag } from "@/domain/catalog/snapshot.ts";
import { reportKinds } from "@/services/api/submissions-client.ts";

const props = defineProps<{
  resource: Resource;
  tags: ReadonlyMap<string, Tag>;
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
const metadata = computed(() =>
  [
    duration.value,
    props.resource.uploaderName ? "UP 主：" + props.resource.uploaderName : "",
  ]
    .filter(Boolean)
    .join(" · "),
);
const labels = computed(() =>
  [...new Set(props.resource.tagIds)]
    .flatMap((id) => {
      const tag = props.tags.get(id);
      return tag ? [tag] : [];
    })
    .sort(
      (a, b) =>
        Number(["on", "off"].includes(a.id)) -
          Number(["on", "off"].includes(b.id)) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    ),
);
const vocal = computed(() =>
  unavailable.value
    ? []
    : labels.value.filter((tag) =>
        ["on", "off", "vocal-pending-confirmation"].includes(tag.id),
      ),
);
const catalog = useCatalogStore(),
  edit = useEditingStore(),
  submissions = useSubmissionStore();
const review = computed(
  () =>
    ({ unreviewed: "未审核", rejected: "已拒绝", reviewed: "" })[
      props.resource.review
    ],
);
// 编辑模式下显示还没处理的报错
const reports = computed(() =>
  props.editing
    ? (edit.reports.get(props.resource.id) ?? []).map(
        (report) =>
          "被报错：" +
          reportKinds[report.kind] +
          (report.note ? "（" + report.note + "）" : ""),
      )
    : [],
);
const pick = computed(() => "video:" + props.resource.id);
const drop = useTagDrop("video", () => props.resource.id);
const { highlighted } = drop;
const editableTags = computed(() =>
  labels.value.filter(
    (tag) =>
      !tag.id.startsWith("uploader-") &&
      !isDerivedTag(tag.id) &&
      tag.id !== "resource-unavailable" &&
      (!unavailable.value ||
        !["on", "off", "vocal-unmarked", "vocal-pending-confirmation"].includes(
          tag.id,
        )),
  ),
);
function copy() {
  if (url.value)
    emit("copy", videoShareText(props.resource.title, url.value), true);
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
    }"
    @click="chooseResource"
    @dragover="drop.over"
    @dragleave="drop.leave"
    @drop="drop.drop"
    :data-resource-id="resource.id"
    :data-drop-video="editing ? resource.id : undefined"
  >
    <div class="video-info">
      <a
        v-if="url"
        class="resource-link"
        :href="url"
        target="_blank"
        rel="noreferrer"
        @click="openResource"
      >
        <strong>{{ resource.title }}</strong>
      </a>
      <a
        v-else
        class="resource-link"
        aria-disabled="true"
        :title="unavailable ? status : undefined"
        @click="unavailable && emit('unavailable')"
      >
        <strong>{{ resource.title }}</strong>
      </a>
      <div class="video-meta">
        <span v-if="metadata" class="resource-meta-text">{{ metadata }}</span>
        <span class="video-tags">
          <ResourceEditControls
            v-if="editing"
            :resource="resource"
            :labels="editableTags"
            variant="tags"
          />
          <span
            v-if="review"
            class="mini-tag review-badge"
            :data-review="resource.review"
            >{{ review }}</span
          >
          <span
            v-for="text in reports"
            :key="text"
            class="mini-tag report-badge"
            data-open-report
            >{{ text }}</span
          >
          <span v-if="unavailable" class="video-resource-status"
            ><span class="mini-tag">{{ status }}</span></span
          >
        </span>
        <button
          v-if="catalog.online && !batch && !editing"
          type="button"
          class="text-button report-link"
          :data-report-video="resource.id"
          title="报错：歌曲关联错误、链接失效或标签有误"
          @click="submissions.openReport(resource)"
        >
          报错
        </button>
      </div>
    </div>
    <ResourceEditControls
      v-if="editing"
      :resource="resource"
      :labels="editableTags"
      variant="actions"
    />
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
        :aria-label="'点歌：' + resource.title"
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
    </div>
    <BatchPickBox
      v-if="batch"
      :label="'选择资源 ' + resource.title"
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
  .review-badge[data-review="rejected"],
  .report-badge {
    color: var(--danger);
  }
  .report-link {
    min-block-size: 0;
    padding: 0;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .report-link:hover {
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
    color: inherit;
    text-decoration: none;
  }
  .resource-link {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .video-edit-row .resource-link {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .resource-link strong {
    font-weight: 500;
  }
  .resource-link[href]:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .resource-unavailable .resource-link {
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
