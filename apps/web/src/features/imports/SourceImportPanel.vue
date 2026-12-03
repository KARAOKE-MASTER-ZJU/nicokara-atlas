<script setup lang="ts">
import { ref } from "vue";
import { errorMessage } from "@/services/api/http.ts";
import TaskField from "@/features/tasks/TaskField.vue";
import TaskSurface from "@/features/tasks/TaskSurface.vue";

const props = defineProps<{ start: (source: string) => Promise<string> }>();
const input = ref(""),
  status = ref(""),
  busy = ref(false),
  missing = ref(false);
const message = "请输入 Bilibili 链接或 UP 主 UID。";

function invalid() {
  missing.value = true;
  status.value = message;
}
async function submit() {
  if (busy.value) return;
  const source = input.value.trim();
  if (!source) {
    invalid();
    return;
  }
  busy.value = true;
  status.value = "正在提交任务…";
  try {
    const job = await props.start(source);
    input.value = "";
    status.value = "已开始导入，任务 " + job + "。关闭网页后仍会继续。";
  } catch (error) {
    status.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <TaskSurface
    id="task-import"
    title="链接导入"
    heading-id="source-import-heading"
  >
    <form
      method="post"
      action="/api/resource-jobs"
      class="collection-import-body"
      aria-labelledby="source-import-heading"
      @submit.prevent="submit"
    >
      <TaskField for-id="sourceImportInput" label="B 站链接或 UID">
        <input
          id="sourceImportInput"
          v-model="input"
          name="input"
          required
          :disabled="busy"
          :aria-invalid="missing"
          :aria-describedby="
            missing ? 'sourceImportHelp sourceImportStatus' : 'sourceImportHelp'
          "
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          placeholder="粘贴 B 站链接或输入 UID"
          @invalid="invalid"
          @input="
            missing = false;
            status = '';
          "
        />
      </TaskField>
      <button type="submit" class="primary-button" :disabled="busy">
        开始导入
      </button>
      <small id="sourceImportHelp" class="field-help"
        >支持视频、UP 主空间、合集和收藏夹链接。</small
      >
      <p id="sourceImportStatus" class="field-help" role="status">
        {{ status }}
      </p>
    </form>
  </TaskSurface>
</template>

<style scoped>
@layer components {
  .collection-import-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: end;
    gap: 8px;
  }
  .field-help {
    grid-column: 1 / -1;
    color: var(--muted);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
  .field-help:empty {
    display: none;
  }
  button {
    min-block-size: 40px;
  }
  @media (max-width: 390px) {
    .collection-import-body {
      grid-template-columns: minmax(0, 1fr);
    }
    button {
      justify-self: end;
    }
  }
}
</style>
