<script setup lang="ts">
import type { HistorySummary } from "../../services/storage/catalog-history.ts";
defineProps<{ items: readonly HistorySummary[]; busy: boolean }>();
const emit = defineEmits<{ restore: [id: number] }>();
</script>

<template>
  <div v-if="items.length" class="history-list">
    <div v-for="item in items" :key="item.id" class="history-item">
      <div>
        <strong>{{ new Date(item.createdAt).toLocaleString("zh-CN") }}</strong>
        <span
          >{{ item.reason }} · {{ item.summary.tracks }} 首歌曲 ·
          {{ item.summary.videos }} 个资源</span
        >
      </div>
      <button
        type="button"
        :data-history-restore="item.id"
        :disabled="busy"
        @click="emit('restore', item.id)"
      >
        恢复
      </button>
    </div>
  </div>
  <p v-else class="dialog-hint">尚无已保存的编辑版本</p>
</template>

<style scoped>
@layer components {
  .history-list {
    display: grid;
  }
  .history-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    padding-block: 12px;
  }
  .history-item + .history-item {
    border-block-start: 1px solid var(--line);
  }
  .history-item:first-child {
    padding-block-start: 0;
  }
  .history-item:last-child {
    padding-block-end: 0;
  }
  .history-item span {
    display: block;
    color: var(--muted);
    font-size: var(--text-small);
  }
}
</style>
