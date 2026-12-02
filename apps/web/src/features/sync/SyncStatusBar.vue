<script setup lang="ts">
import type { SyncState } from "../../services/sync/library-sync.ts";

defineProps<{ state: SyncState }>();
const emit = defineEmits<{ retry: []; conflict: [] }>();
</script>

<template>
  <div
    class="sync-status atlas-frame"
    :data-state="state.status"
    :hidden="state.status === 'synced'"
  >
    <span role="status">{{ state.message }}</span>
    <button
      v-if="state.status === 'error' || state.status === 'pending'"
      type="button"
      data-sync-retry
      @click="emit('retry')"
    >
      重试同步
    </button>
    <button
      v-if="state.status === 'conflict'"
      type="button"
      data-sync-conflict
      @click="emit('conflict')"
    >
      处理冲突
    </button>
  </div>
</template>

<style scoped>
@layer components {
  .sync-status:not([hidden]) {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 12px;
    padding-block: 7px;
    color: var(--secondary);
    font-size: var(--text-small);
  }
  .sync-status[data-state="error"] {
    color: var(--danger);
  }
}
</style>
