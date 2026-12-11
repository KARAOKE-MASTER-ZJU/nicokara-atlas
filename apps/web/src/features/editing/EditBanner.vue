<script setup lang="ts">
defineProps<{ dirty: boolean; busy: boolean; canUndo: boolean }>();
const emit = defineEmits<{ undo: []; cancel: []; save: [] }>();
</script>

<template>
  <section class="edit-banner" aria-label="编辑操作">
    <div class="edit-banner-inner atlas-frame">
      <div>
        <strong>编辑模式</strong>
        <span>{{ dirty ? "有未保存的修改" : "没有未保存的修改" }}</span>
      </div>
      <div class="edit-banner-actions">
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
  .edit-banner-inner,
  .edit-banner-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .edit-banner-inner {
    justify-content: space-between;
    gap: 12px;
    padding-block: 10px;
  }
  .edit-banner-inner > div:first-child {
    display: flex;
    align-items: baseline;
    gap: 9px;
  }
  .edit-banner-inner strong {
    color: var(--accent);
  }
  .edit-banner-inner span {
    color: var(--secondary);
    font-size: var(--text-small);
  }
  @media (max-width: 960px) {
    .edit-banner-inner {
      padding-inline: 14px;
    }
  }
}
</style>
