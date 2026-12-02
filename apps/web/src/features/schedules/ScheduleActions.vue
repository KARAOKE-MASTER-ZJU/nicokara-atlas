<template>
  <div class="schedule-actions"><slot /></div>
</template>

<style scoped>
@layer components {
  .schedule-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: end;
    gap: 5px 8px;
  }
}
</style>
