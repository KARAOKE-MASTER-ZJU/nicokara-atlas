<script setup lang="ts">
defineProps<{ text: string }>();
</script>

<template>
  <div v-if="text" class="action-toast" role="status">{{ text }}</div>
</template>

<style scoped>
@layer components {
  .action-toast {
    position: fixed;
    z-index: 40;
    inset: auto auto max(14px, env(safe-area-inset-bottom)) 50%;
    transform: translateX(-50%);
    inline-size: max-content;
    max-inline-size: calc(100% - 24px);
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    padding: 8px 12px;
    color: var(--secondary);
    background: var(--surface);
    box-shadow: var(--shadow);
    font-size: var(--text-small);
    overflow-wrap: anywhere;
  }
}
</style>
