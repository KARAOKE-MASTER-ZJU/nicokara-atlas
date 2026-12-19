<script setup lang="ts">
import AtlasIcon from "@/components/ui/AtlasIcon.vue";

defineProps<{
  dirty: boolean;
  busy: boolean;
  canUndo: boolean;
  canCurate?: boolean;
}>();
const emit = defineEmits<{
  artists: [];
  undo: [];
  cancel: [];
  save: [];
}>();
</script>

<template>
  <section class="edit-banner" aria-label="编辑操作">
    <div class="edit-banner-inner atlas-frame">
      <div class="edit-banner-head">
        <div class="edit-banner-meta">
          <strong>编辑模式</strong>
          <span>{{ dirty ? "有未保存的修改" : "没有未保存的修改" }}</span>
        </div>
        <button
          v-if="canCurate"
          type="button"
          class="text-button banner-artists-btn"
          data-edit-artists
          :disabled="busy"
          @click="emit('artists')"
        >
          <AtlasIcon name="mic" />演唱者别名
        </button>
      </div>
      <div class="edit-banner-actions" :class="{ 'has-divider': canCurate }">
        <button
          type="button"
          data-undo-edit
          :disabled="busy || !canUndo"
          @click="emit('undo')"
        >
          撤回上一步
        </button>
        <button
          type="button"
          data-cancel-edit
          :disabled="busy"
          @click="emit('cancel')"
        >
          取消
        </button>
        <button
          type="button"
          class="primary-button"
          data-save-edit
          :disabled="busy"
          @click="emit('save')"
        >
          保存更改
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
@layer components {
  .edit-banner {
    background: var(--accent-soft);
    border-block-end: 1px solid var(--accent-border);
  }
  .edit-banner-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding-block: 10px;
  }
  .edit-banner-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex: 1;
    min-inline-size: 0;
  }
  .edit-banner-meta {
    display: flex;
    align-items: baseline;
    gap: 9px;
    min-inline-size: 0;
  }
  .edit-banner-meta strong {
    color: var(--accent);
    white-space: nowrap;
  }
  .edit-banner-meta span {
    color: var(--secondary);
    font-size: var(--text-small);
    white-space: nowrap;
  }
  .banner-artists-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-block-size: 28px;
    padding: 2px 8px;
    color: var(--accent);
    white-space: nowrap;
  }
  .banner-artists-btn :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .banner-artists-btn:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    color: var(--accent-hover);
  }
  .edit-banner-actions {
    display: flex;
    align-items: center;
    gap: 7px;
    flex: none;
  }
  .edit-banner-actions.has-divider {
    padding-inline-start: 10px;
    border-inline-start: 1px solid var(--accent-border);
  }
  @media (max-width: 960px) {
    .edit-banner-inner {
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
      padding: 9px 14px;
    }
    .edit-banner-actions,
    .edit-banner-actions.has-divider {
      padding-inline-start: 0;
      border-inline-start: 0;
      justify-content: flex-end;
    }
    .edit-banner-actions > button:first-child {
      margin-inline-end: auto;
    }
  }
}
</style>
