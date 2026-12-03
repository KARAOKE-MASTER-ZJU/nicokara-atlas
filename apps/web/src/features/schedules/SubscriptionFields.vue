<script setup lang="ts">
import { nextTick, useId, useTemplateRef } from "vue";
import TaskField from "@/features/tasks/TaskField.vue";

const props = defineProps<{ busy: boolean }>();
const values = defineModel<{ id: number; input: string }[]>({ required: true });
const prefix = useId(),
  root = useTemplateRef("root");
let ordinal = values.value.length;

function add() {
  if (props.busy || values.value.length >= 20) return;
  values.value = [...values.value, { id: ++ordinal, input: "" }];
  void nextTick(() =>
    root.value
      ?.querySelector<HTMLInputElement>(
        'input:last-of-type[id="' + prefix + "-" + ordinal + '"]',
      )
      ?.focus(),
  );
}
function update(id: number, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const input = event.target.value;
  values.value = values.value.map((row) =>
    row.id === id ? { ...row, input } : row,
  );
}
</script>

<template>
  <div ref="root" class="subscription-inputs">
    <div
      v-for="(row, index) in values"
      :key="row.id"
      class="subscription-input-row"
    >
      <TaskField
        :for-id="prefix + '-' + row.id"
        :label="
          '收藏集链接／UP 主 UID' + (values.length > 1 ? ' ' + (index + 1) : '')
        "
      >
        <input
          :id="prefix + '-' + row.id"
          :value="row.input"
          name="input"
          required
          maxlength="2000"
          :disabled="busy"
          placeholder="收藏夹、合集、UP 主空间链接或 UID"
          :aria-describedby="prefix + '-help'"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          @input="update(row.id, $event)"
        />
      </TaskField>
      <button
        v-if="values.length > 1"
        type="button"
        :disabled="busy"
        :aria-label="'移除第 ' + (index + 1) + ' 条来源'"
        @click="values = values.filter((item) => item.id !== row.id)"
      >
        ×
      </button>
    </div>
    <small :id="prefix + '-help'" class="field-help"
      >输入 UP 主 UID 或空间链接，可订阅其全部公开投稿；后续按 nicokara
      规则筛选。</small
    >
    <button type="button" :disabled="busy || values.length >= 20" @click="add">
      添加来源
    </button>
    <small class="field-help"
      >一次最多添加 20 个订阅，可混合填写收藏集和 UP 主。</small
    >
  </div>
</template>

<style scoped>
@layer components {
  .subscription-inputs {
    grid-column: 1 / -1;
    display: grid;
    gap: 6px;
    min-inline-size: 0;
  }
  .subscription-input-row {
    display: flex;
    align-items: end;
    gap: 6px;
  }
  .subscription-input-row > :first-child {
    flex: 1;
    min-inline-size: 0;
  }
  .field-help {
    color: var(--muted);
    font-size: var(--text-small);
  }
}
</style>
