<script setup lang="ts">
import { computed } from "vue";
import { safeResourceUrl } from "../../domain/catalog/resources.ts";
import {
  scheduleDate,
  scheduleFrequency,
  scheduleStatus,
  scheduleTitle,
  subscriptionSource,
  taskRunning,
} from "../../domain/schedules/model.ts";
import type {
  ScheduleAction,
  ScheduledTask,
} from "../../domain/schedules/model.ts";
import ScheduleActions from "./ScheduleActions.vue";

const props = defineProps<{ task: ScheduledTask; busy: boolean }>();
const emit = defineEmits<{ control: [action: ScheduleAction]; edit: [] }>();
const subscription = computed(() => props.task.kind === "subscription");
const running = computed(() => taskRunning(props.task));
const title = computed(() => scheduleTitle(props.task));
const lastRun = computed(() =>
  props.task.lastRun
    ? scheduleDate(props.task.lastRun) + " · " + scheduleStatus(props.task)
    : "",
);
const source = computed(() => subscriptionSource(props.task.config));
</script>

<template>
  <article
    class="schedule-card"
    :class="{ maintenance: !subscription }"
    :data-schedule-id="task.id"
  >
    <div class="schedule-card-heading">
      <strong>{{ title }}</strong>
      <span
        v-if="!subscription"
        class="schedule-state"
        :class="{ 'is-enabled': task.enabled }"
        >{{ task.enabled ? "已启用" : "已暂停" }}</span
      >
      <button
        v-else
        type="button"
        class="subscription-delete-button"
        :aria-label="'删除订阅：' + title"
        :disabled="running || busy"
        :title="running ? '更新完成后可删除订阅' : undefined"
        @click="emit('control', 'delete')"
      >
        删除订阅
      </button>
    </div>
    <template v-if="subscription">
      <p class="subscription-details">
        <span>{{ source.title }}</span
        ><span
          >UP 主：<a
            v-if="source.ownerUrl"
            :href="source.ownerUrl"
            target="_blank"
            rel="noopener noreferrer"
            >{{ source.ownerName }}</a
          ><template v-else>{{ source.ownerName }}</template></span
        >
        <span v-if="source.count">{{ source.count }}</span>
      </p>
      <p class="schedule-source">
        <a
          v-if="safeResourceUrl(source.url)"
          :href="safeResourceUrl(source.url)"
          target="_blank"
          rel="noopener noreferrer"
          >{{ source.linkTitle }}</a
        >
        <span
          v-if="
            task.name !== '订阅收藏集更新' &&
            task.name !== task.config.sourceInfo?.title
          "
        >
          · {{ task.name }}</span
        >
      </p>
      <p v-if="source.uploader" class="field-help">
        检查全部公开投稿，仅导入符合 nicokara 过滤规则的资源。
      </p>
      <p v-if="task.config.sourceUnavailable" class="field-help" role="alert">
        来源不存在或已删除，已停止自动更新。可点击旁边的“删除订阅”移除；已导入的歌曲和资源会保留。
      </p>
      <p
        v-else-if="task.config.sourceInfoPending"
        class="field-help"
        role="status"
      >
        已保存，正在后台读取来源信息。
      </p>
      <p v-else-if="task.config.sourceInfoError" class="field-help">
        暂时无法读取来源信息，下次更新时重试。
      </p>
      <p class="subscription-last-run">
        {{ lastRun ? "最近更新：" + lastRun : "未更新" }}
      </p>
    </template>
    <dl v-else class="schedule-times">
      <div>
        <dt>更新频率</dt>
        <dd>{{ scheduleFrequency(task.config) }}</dd>
      </div>
      <div>
        <dt>下次执行</dt>
        <dd>{{ task.enabled ? scheduleDate(task.nextRun) : "暂停中" }}</dd>
      </div>
      <div>
        <dt>上次执行</dt>
        <dd>{{ lastRun || "未执行" }}</dd>
      </div>
    </dl>
    <p
      v-if="task.summary"
      class="schedule-result"
      :role="task.lastStatus === 'failed' ? 'alert' : undefined"
    >
      {{ task.summary }}
    </p>
    <ScheduleActions v-if="!subscription">
      <button
        type="button"
        :disabled="busy"
        @click="emit('control', task.enabled ? 'disable' : 'enable')"
      >
        {{ task.enabled ? "暂停" : "启用" }}
      </button>
      <button
        type="button"
        :disabled="running || busy"
        @click="emit('control', 'run')"
      >
        立即执行
      </button>
      <button type="button" :disabled="running || busy" @click="emit('edit')">
        设置
      </button>
    </ScheduleActions>
  </article>
</template>

<style scoped>
@layer components {
  .schedule-card {
    padding-block: 14px;
    min-inline-size: 0;
    border-block-end: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  .schedule-card:first-of-type {
    padding-block-start: 0;
  }
  .schedule-card:last-child {
    padding-block-end: 0;
    border-block-end: 0;
  }
  .maintenance {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, auto) auto;
    align-items: center;
    gap: 6px 16px;
  }
  .maintenance .schedule-result {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  .schedule-card-heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 7px;
  }
  :is(
    .schedule-state,
    .schedule-result,
    .subscription-details,
    .subscription-last-run,
    .schedule-source,
    .field-help
  ) {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .schedule-state.is-enabled {
    color: var(--success);
  }
  .schedule-times {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin: 0;
    font-size: var(--text-small);
  }
  .schedule-times div {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .schedule-times dt {
    color: var(--muted);
  }
  .schedule-times dd {
    margin: 0;
  }
  .schedule-result {
    margin-block: 4px;
  }
  .subscription-details {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .subscription-delete-button:hover {
    color: var(--danger);
  }
  @media (max-width: 960px) {
    .maintenance {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
    }
    .maintenance .schedule-result {
      grid-column: auto;
      grid-row: auto;
    }
  }
}
</style>
