<script setup lang="ts">
import { computed } from "vue";
import type {
  CheckJob,
  ResourceJob,
  TaskControl,
  TaskJob,
  TaskLane,
  VocalJob,
} from "../../domain/tasks/model.ts";
import {
  presentCheck,
  presentResource,
  presentVocal,
} from "../../domain/tasks/progress.ts";
import TaskProgressCard from "./TaskProgressCard.vue";

const props = defineProps<{
  resource: ResourceJob | null;
  checks: readonly CheckJob[];
  vocals: readonly VocalJob[];
  busy: (key: string) => boolean;
}>();
const emit = defineEmits<{
  control: [lane: TaskLane, job: TaskJob, action: TaskControl];
  retry: [trackIds: readonly string[]];
}>();
const lanes = computed(() =>
  [
    {
      id: "resource",
      label: "搜索资源进度",
      cards: props.resource
        ? [presentResource(props.resource, Date.now())]
        : [],
    },
    {
      id: "vocal",
      label: "Vocal标注进度",
      cards: props.vocals.map(presentVocal),
    },
    {
      id: "check",
      label: "资源检查进度",
      cards: props.checks.map(presentCheck),
    },
  ].filter((lane) => lane.cards.length),
);
</script>

<template>
  <div v-if="lanes.length" class="task-progress-area" aria-label="任务进度">
    <section
      v-for="lane in lanes"
      :key="lane.id"
      class="entry-task-section"
      :aria-label="lane.label"
      :data-resource-job-host="lane.id === 'resource' ? '' : undefined"
      :data-vocal-job-host="lane.id === 'vocal' ? '' : undefined"
      :data-resource-check-host="lane.id === 'check' ? '' : undefined"
    >
      <TaskProgressCard
        v-for="card in lane.cards"
        :key="card.job.id"
        :card="card"
        :busy="busy"
        @control="(kind, job, action) => emit('control', kind, job, action)"
        @retry="emit('retry', $event)"
      />
    </section>
  </div>
</template>

<style scoped>
@layer components {
  .task-progress-area {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    margin-block-end: 18px;
  }
  .entry-task-section {
    display: grid;
    min-inline-size: 0;
  }
  @media (max-width: 960px) {
    .task-progress-area {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
