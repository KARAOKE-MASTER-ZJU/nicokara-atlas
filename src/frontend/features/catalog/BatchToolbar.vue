<script setup lang="ts">
defineProps<{songs: number; videos: number; favoritesPage: boolean; favoriteBusy: boolean; ktvDisabled: boolean}>()
const emit = defineEmits<{pickAll: []; pickPage: []; clear: []; favorite: []; queue: []}>()
</script>

<template>
  <div class="batch-export-bar">
    <div class="batch-export-summary">
      <strong data-batch-count>已选 {{ songs }} 首歌曲 · {{ videos }} 个资源</strong>
      <button type="button" data-batch-select-all @click="emit('pickAll')">选择所有歌曲</button>
      <button type="button" data-batch-all @click="emit('pickPage')">全选本页歌曲</button>
      <button type="button" data-batch-clear @click="emit('clear')">清空选择</button>
    </div>
    <button type="button" data-batch-favorite :disabled="favoriteBusy || !(songs + videos)" @click="emit('favorite')">{{ favoritesPage ? '管理收藏合集' : '添加收藏' }}</button>
    <button type="button" data-ktv-batch :disabled="ktvDisabled" @click="emit('queue')">批量点歌</button>
  </div>
</template>

<style scoped>
@layer components {
  .batch-export-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; padding: 8px 15px; background: var(--accent-soft); border-block-end: 1px solid var(--line); }
  .batch-export-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
  .batch-export-summary strong { padding-inline-end: 3px; }
}
</style>
