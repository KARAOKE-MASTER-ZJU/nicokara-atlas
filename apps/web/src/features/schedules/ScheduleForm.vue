<script setup lang="ts">
import { onMounted, reactive, ref, useId, useTemplateRef } from "vue";
import {
  metadataSources,
  scheduleFrequency,
  weekdays,
} from "@/domain/schedules/model.ts";
import type { ScheduleDraft } from "@/domain/schedules/model.ts";
import TaskField from "@/features/tasks/TaskField.vue";
import ScheduleActions from "./ScheduleActions.vue";
import SubscriptionFields from "./SubscriptionFields.vue";

const props = defineProps<{
  initial: ScheduleDraft;
  busy: boolean;
  save: (
    draft: ScheduleDraft,
    inputs: readonly string[],
  ) => Promise<string[] | undefined>;
}>();
const emit = defineEmits<{ cancel: [] }>();
const id = useId(),
  form = useTemplateRef("form");
const draft = reactive({
  ...props.initial,
  config: { ...props.initial.config },
});
const inputs = ref([{ id: 1, input: "" }]);
const subscription = draft.kind === "subscription";
const showTiming = !subscription || draft.sharedTiming;
onMounted(() => form.value?.querySelector<HTMLInputElement>("input")?.focus());

async function submit() {
  if (props.busy) return;
  const sources = inputs.value.map((row) => row.input.trim());
  const payload = {
    ...draft,
    config: {
      ...draft.config,
      cadence:
        draft.config.cadence === "hourly"
          ? ("daily" as const)
          : draft.config.cadence,
    },
  };
  const rejected = await props.save(payload, sources);
  if (rejected)
    inputs.value = inputs.value.filter((row) =>
      rejected.includes(row.input.trim()),
    );
}
</script>

<template>
  <form
    ref="form"
    method="post"
    action="/api/schedules"
    class="schedule-form"
    data-schedule-form
    :aria-labelledby="id + '-title'"
    @submit.prevent="submit"
  >
    <h3 :id="id + '-title'">
      {{
        draft.sharedTiming
          ? "订阅更新设置"
          : subscription
            ? "添加订阅"
            : "任务设置"
      }}
    </h3>
    <div class="schedule-fields">
      <TaskField v-if="!subscription" :for-id="id + '-name'" label="任务名称">
        <input
          :id="id + '-name'"
          v-model="draft.name"
          name="name"
          required
          maxlength="80"
          :disabled="busy"
          autocomplete="off"
        />
      </TaskField>
      <TaskField
        v-if="draft.kind === 'metadata'"
        :for-id="id + '-source'"
        label="更新来源"
      >
        <select
          :id="id + '-source'"
          v-model="draft.config.source"
          name="source"
          disabled
        >
          <option
            v-for="(name, value) in metadataSources"
            :key="value"
            :value="value"
          >
            {{ name }}
          </option>
        </select>
      </TaskField>
      <SubscriptionFields
        v-if="subscription && !draft.sharedTiming"
        v-model="inputs"
        :busy="busy"
      />
      <template v-if="showTiming">
        <TaskField :for-id="id + '-cadence'" label="频率">
          <select
            :id="id + '-cadence'"
            v-model="draft.config.cadence"
            name="cadence"
            :disabled="busy"
          >
            <option value="daily">每天</option>
            <option value="weekly">每周</option>
          </select>
        </TaskField>
        <TaskField
          :for-id="id + '-weekday'"
          label="星期"
          v-show="draft.config.cadence === 'weekly'"
        >
          <select
            :id="id + '-weekday'"
            v-model.number="draft.config.weekday"
            name="weekday"
            :disabled="busy"
          >
            <option v-for="(day, index) in weekdays" :key="day" :value="index">
              {{ day }}
            </option>
          </select>
        </TaskField>
        <TaskField :for-id="id + '-time'" label="北京时间">
          <input
            :id="id + '-time'"
            v-model="draft.config.time"
            name="time"
            type="time"
            required
            :disabled="busy"
          />
        </TaskField>
      </template>
      <p v-else class="schedule-wide field-help">
        所有订阅统一在
        {{ scheduleFrequency(draft.config) }} 更新，可在栏目顶部修改。
      </p>
    </div>
    <p class="field-help">
      {{
        draft.kind === "scan"
          ? "检查资源是否可用，并刷新评分。"
          : draft.kind === "metadata"
            ? "更新歌曲资料，保留手动修改。"
            : "仅导入符合 nicokara 过滤规则的新资源，已有资源会跳过。"
      }}
    </p>
    <ScheduleActions>
      <button type="submit" :disabled="busy">
        {{ busy ? "正在保存…" : "保存设置" }}
      </button>
      <button type="button" :disabled="busy" @click="emit('cancel')">
        取消
      </button>
    </ScheduleActions>
  </form>
</template>

<style scoped>
@layer components {
  .schedule-form {
    display: grid;
    gap: 8px;
    margin-block: 8px;
    padding: 12px;
    background: var(--subtle);
    border-radius: var(--control-radius);
  }
  .schedule-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 20px;
  }
  .schedule-wide {
    grid-column: 1 / -1;
  }
  .field-help {
    color: var(--muted);
    font-size: var(--text-small);
  }
  @media (max-width: 960px) {
    .schedule-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
