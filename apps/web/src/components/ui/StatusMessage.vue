<script setup lang="ts">
defineProps<{ text: string; tone?: "error" | "muted" }>();
</script>

<template>
  <span class="status-message" role="status" :class="tone">{{ text }}</span>
</template>

<style scoped>
@layer components {
  .status-message {
    font-size: var(--text-small);
    color: var(--secondary);
  }
  .status-message:empty {
    display: none;
  }
  .error {
    color: var(--danger);
  }
  .muted {
    color: var(--muted);
  }
}
</style>
