<template>
  <div class="entry-action-row"><slot /></div>
</template>

<style scoped>
@layer components {
  .entry-action-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-block-start: 20px;
    padding-block-start: 16px;
    border-block-start: 1px solid var(--line);
  }
  :slotted(small) {
    color: var(--muted);
    font-size: var(--text-small);
  }
  :slotted(small:empty) {
    display: none;
  }
  :slotted(button:first-of-type) {
    margin-inline-start: auto;
  }
}
</style>
