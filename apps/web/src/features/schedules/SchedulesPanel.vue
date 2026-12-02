<script setup lang="ts">
import {
  scheduleFrequency,
  taskRunning,
} from "../../domain/schedules/model.ts";
import TaskSurface from "../tasks/TaskSurface.vue";
import ScheduleActions from "./ScheduleActions.vue";
import ScheduleCard from "./ScheduleCard.vue";
import ScheduleForm from "./ScheduleForm.vue";
import { useSchedules } from "./use-schedules.ts";

const props = defineProps<{ active: boolean }>();
const {
  data,
  loaded,
  loadError,
  notice,
  busy,
  form,
  expanded,
  maintenance,
  subscriptions,
  usable,
  enabled,
  edit,
  add,
  settings,
  close,
  apply,
  control,
  controlAll,
} = useSchedules(() => props.active);
</script>

<template>
  <section
    id="task-schedules"
    class="scheduled-tasks-panel"
    aria-label="定时任务与订阅"
  >
    <div class="schedule-list">
      <TaskSurface title="自动维护任务">
        <ScheduleForm
          v-if="form && form.initial.kind !== 'subscription'"
          :key="form.key"
          :initial="form.initial"
          :busy="busy"
          :save="apply"
          @cancel="close"
        />
        <div class="schedule-automations">
          <ScheduleCard
            v-for="task in maintenance"
            :key="task.id"
            :task="task"
            :busy="busy"
            @control="control(task, $event)"
            @edit="edit(task)"
          />
          <p v-if="!loaded && !loadError" class="schedule-notice">正在加载…</p>
          <p v-else-if="loaded && !maintenance.length" class="schedule-notice">
            暂无任务
          </p>
        </div>
      </TaskSurface>
      <TaskSurface
        v-if="loaded"
        title="B 站来源订阅"
        compact-heading
        aria-label="B 站来源订阅"
      >
        <template #heading>
          <span class="schedule-notice"
            >{{ subscriptions.length }} 个订阅 ·
            {{ scheduleFrequency(data.subscriptionTiming) }}</span
          >
          <button type="button" :disabled="busy" @click="add">添加订阅</button>
          <button
            type="button"
            :aria-expanded="expanded"
            aria-controls="subscription-list"
            @click="expanded = !expanded"
          >
            {{ expanded ? "收起列表" : "查看列表" }}
          </button>
        </template>
        <ScheduleActions class="subscription-group-actions">
          <span class="schedule-notice">{{
            enabled ? "已启用" : "已暂停"
          }}</span>
          <button
            type="button"
            :disabled="busy || !usable.length"
            @click="controlAll(enabled ? 'disable' : 'enable')"
          >
            {{ enabled ? "暂停" : "启用" }}
          </button>
          <button
            type="button"
            :disabled="busy || !usable.length || usable.every(taskRunning)"
            @click="controlAll('run')"
          >
            立即更新
          </button>
          <button type="button" :disabled="busy" @click="settings">设置</button>
        </ScheduleActions>
        <ScheduleForm
          v-if="form && form.initial.kind === 'subscription'"
          :key="form.key"
          :initial="form.initial"
          :busy="busy"
          :save="apply"
          @cancel="close"
        />
        <div id="subscription-list" :hidden="!expanded">
          <ScheduleCard
            v-for="task in subscriptions"
            :key="task.id"
            :task="task"
            :busy="busy"
            @control="control(task, $event)"
          />
          <p v-if="!subscriptions.length" class="schedule-notice">
            还没有订阅。可添加收藏集或 UP 主全部视频。
          </p>
        </div>
      </TaskSurface>
    </div>
    <p class="schedule-notice" role="status">{{ notice }}</p>
    <p class="schedule-notice schedule-error" role="status">{{ loadError }}</p>
  </section>
</template>

<style scoped>
@layer components {
  .schedule-list {
    display: grid;
    gap: 20px;
  }
  .schedule-notice {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .schedule-notice:empty {
    display: none;
  }
  .schedule-error {
    color: var(--danger);
  }
  .subscription-group-actions {
    margin-block: 6px;
  }
}
</style>
