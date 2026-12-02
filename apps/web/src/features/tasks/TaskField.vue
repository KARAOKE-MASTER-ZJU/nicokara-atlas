<script setup lang="ts">
defineProps<{ forId: string; label: string; optional?: boolean }>();
</script>

<template>
  <div class="task-field">
    <label :for="forId"
      >{{ label }}<span v-if="optional" class="optional">选填</span></label
    >
    <slot />
  </div>
</template>

<style scoped>
@layer components {
  .task-field {
    display: grid;
    min-inline-size: 0;
    gap: 6px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .optional {
    margin-inline-start: 4px;
    color: var(--muted);
    font-weight: 400;
  }
  :slotted(input),
  :slotted(select),
  :slotted(textarea) {
    min-inline-size: 0;
    inline-size: 100%;
    padding-inline: 12px;
    font-size: var(--text-body);
    font-weight: 400;
  }
  @media (pointer: coarse) {
    :slotted(input),
    :slotted(select),
    :slotted(textarea) {
      font-size: 1rem;
    }
  }
}
</style>
