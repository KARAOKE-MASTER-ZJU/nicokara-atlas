<script setup lang="ts">
import { computed } from "vue";
import { activeTask } from "../../domain/tasks/model.ts";
import type {
  TaskControl,
  TaskJob,
  TaskLane,
} from "../../domain/tasks/model.ts";
import { resourceJobLabel } from "../../domain/tasks/progress.ts";
import type { ProgressCard } from "../../domain/tasks/progress.ts";

const props = defineProps<{
  card: ProgressCard;
  busy: (key: string) => boolean;
}>();
const emit = defineEmits<{
  control: [lane: TaskLane, job: TaskJob, action: TaskControl];
  retry: [trackIds: readonly string[]];
}>();
const lane = computed(() => props.card.lane);
const live = computed(() => activeTask(props.card.job));
const inFlight = computed(() =>
  props.busy(lane.value + ":" + props.card.job.id),
);
const progressLabels = {
  resource: "搜索资源进度",
  vocal: "Vocal标注进度",
  check: "资源检查进度",
};
const closeLabel = computed(() =>
  lane.value === "resource" ? "关闭已结束任务" : "关闭已完成任务",
);
const toggle = (job: TaskJob) =>
  emit(
    "control",
    lane.value,
    job,
    job.status === "paused" ? "resume" : "pause",
  );
</script>

<template>
  <article
    class="resource-progress-card"
    :class="{ 'resource-progress-completed': !live }"
    :data-task-job="card.job.id"
  >
    <div v-if="card.detail" class="vocal-progress-heading">
      <strong>{{ card.heading }}</strong
      ><span>{{ card.detail }}</span>
    </div>
    <strong v-else>{{ card.heading }}</strong>
    <progress
      :max="card.max"
      :value="card.value"
      :aria-label="progressLabels[lane]"
    ></progress>
    <div class="job-metrics">
      <span v-for="metric in card.metrics" :key="metric.label"
        ><b>{{ metric.value }}</b
        ><small>{{ metric.label }}</small></span
      >
    </div>
    <p class="job-current" role="status">{{ card.notes }}</p>
    <div v-if="live" class="resource-job-actions">
      <button
        type="button"
        :disabled="inFlight"
        data-task-control="pause"
        @click="toggle(card.job)"
      >
        {{ card.job.status === "paused" ? "继续" : "暂停" }}
      </button>
      <button
        type="button"
        :disabled="inFlight"
        data-task-control="cancel"
        @click="emit('control', lane, card.job, 'cancel')"
      >
        停止
      </button>
    </div>
    <div v-else-if="card.retry?.length" class="resource-job-actions">
      <button
        type="button"
        data-retry-resource-job
        :disabled="busy('resource')"
        title="重新搜索本轮失败歌曲"
        @click="emit('retry', card.retry)"
      >
        重试
      </button>
    </div>
    <button
      v-if="!live"
      type="button"
      class="task-close"
      :aria-label="closeLabel"
      :title="closeLabel"
      :disabled="inFlight"
      @click="emit('control', lane, card.job, 'dismiss')"
    >
      ×
    </button>

    <div v-if="card.queue?.length" class="resource-job-queue">
      <strong>排队任务（{{ card.queue.length }}）</strong>
      <p>按顺序执行，无需保持网页打开。</p>
      <div
        v-for="(job, index) in card.queue"
        :key="job.id"
        class="resource-job-queue-row"
        :data-queued-task="job.id"
      >
        <span
          >第 {{ index + 1 }} 个 · {{ resourceJobLabel(job) }} ·
          {{
            job.isImport ? job.source.input : job.trackIds.length + " 首歌曲"
          }}</span
        >
        <button
          type="button"
          :disabled="busy(lane + ':' + job.id)"
          data-task-control="pause"
          @click="toggle(job)"
        >
          {{ job.status === "paused" ? "继续" : "暂停" }}
        </button>
        <button
          type="button"
          data-task-control="cancel"
          :disabled="busy(lane + ':' + job.id)"
          @click="emit('control', lane, job, 'cancel')"
        >
          取消排队
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
@layer components {
  .resource-progress-card {
    position: relative;
    display: grid;
    align-content: start;
    gap: 8px;
    min-inline-size: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    padding: 14px 16px;
  }
  .resource-progress-card + .resource-progress-card {
    margin-block-start: 8px;
  }
  .resource-progress-completed > :is(.vocal-progress-heading, strong) {
    padding-inline-end: 28px;
  }
  .resource-progress-card strong {
    font-weight: 600;
  }
  .resource-progress-card progress {
    display: block;
    appearance: none;
    inline-size: 100%;
    block-size: 6px;
    border: 0;
    border-radius: 5px;
    overflow: clip;
    background: var(--line);
    grid-row: 2;
  }
  .resource-progress-card progress::-webkit-progress-bar {
    background: transparent;
  }
  .resource-progress-card progress::-webkit-progress-value {
    background: var(--accent);
    border-radius: 5px;
  }
  .resource-progress-card progress::-moz-progress-bar {
    background: var(--accent);
    border-radius: 5px;
  }
  .job-metrics {
    display: flex;
    gap: 4px 12px;
    flex-wrap: wrap;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .job-metrics span {
    display: flex;
    gap: 4px;
    align-items: baseline;
    white-space: nowrap;
  }
  .job-metrics small,
  .job-current {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .vocal-progress-heading {
    display: flex;
    gap: 2px 10px;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    font-size: var(--text-small);
  }
  .vocal-progress-heading > span {
    color: var(--muted);
  }
  :is(.resource-job-actions, .resource-job-queue-row) {
    display: flex;
    gap: 5px;
    align-items: center;
    flex-wrap: wrap;
  }
  .resource-job-actions > button {
    min-block-size: 28px;
    padding-inline: 6px;
    border-color: transparent;
    color: var(--accent);
  }
  .task-close {
    position: absolute;
    inset: 4px 4px auto auto;
    min-block-size: 28px;
    padding: 0 6px;
    border-color: transparent;
    font-size: var(--text-title);
  }
  .resource-job-queue {
    display: grid;
    gap: 5px;
    border-block-start: 1px solid var(--line);
    padding-block-start: 8px;
  }
  .resource-job-queue-row span {
    min-inline-size: 0;
    margin-inline-end: auto;
    overflow-wrap: anywhere;
  }
}
</style>
