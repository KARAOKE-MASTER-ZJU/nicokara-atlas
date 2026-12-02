<script setup lang="ts">
defineProps<{ title: string; headingId?: string; compactHeading?: boolean }>();
</script>

<template>
  <section class="task-surface">
    <header class="task-surface-heading" :class="{ compact: compactHeading }">
      <h2 :id="headingId">{{ title }}</h2>
      <slot name="heading" />
    </header>
    <slot />
  </section>
</template>

<style scoped>
@layer components {
  .task-surface {
    min-inline-size: 0;
    padding: 22px 24px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .task-surface-heading {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    margin-block-end: 18px;
    padding-block-end: 14px;
    border-block-end: 1px solid var(--line);
  }
  .compact {
    gap: 5px 8px;
  }
  .compact h2 {
    margin-inline-end: auto;
  }
  h2 {
    font-size: 1rem;
    font-weight: 600;
  }
  @media (max-width: 960px) {
    .task-surface {
      padding: 16px;
    }
  }
}
</style>
