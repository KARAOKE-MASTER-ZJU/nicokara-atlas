<script setup lang="ts">
import { ref, watch } from "vue";

const props = defineProps<{
  page: number;
  pageCount: number;
  // 分页导航的无障碍名称
  label?: string;
}>();
const emit = defineEmits<{ navigate: [page: number] }>();
const inputPage = ref<number | string>(props.page);
watch(
  () => props.page,
  (page) => {
    inputPage.value = page;
  },
);

// 超出范围的页码收到第一页或最后一页（不用浏览器自带的范围提示）
function jump() {
  const page = Math.max(
    1,
    Math.min(props.pageCount, Math.trunc(Number(inputPage.value)) || 1),
  );
  emit("navigate", page);
  inputPage.value = page;
}
</script>

<template>
  <nav
    v-if="pageCount > 1"
    class="song-pagination"
    :aria-label="label ?? '曲库分页'"
  >
    <button
      type="button"
      :disabled="page === 1"
      @click="emit('navigate', page - 1)"
    >
      上一页
    </button>
    <span>{{ page }} / {{ pageCount }}</span>
    <button
      type="button"
      :disabled="page === pageCount"
      @click="emit('navigate', page + 1)"
    >
      下一页
    </button>
    <form class="page-jump" @submit.prevent="jump">
      <label
        >跳至
        <input v-model.number="inputPage" type="number" aria-label="页码" />
        页</label
      >
      <button type="submit">跳转</button>
    </form>
  </nav>
</template>

<style scoped>
@layer components {
  :is(.song-pagination, .page-jump, .page-jump label) {
    display: flex;
    align-items: center;
    gap: 6px 9px;
    flex-wrap: wrap;
  }
  .song-pagination {
    justify-content: center;
    border-block-start: 1px solid var(--line);
    padding: 12px;
  }
  .page-jump label {
    gap: 4px;
  }
  .page-jump input {
    inline-size: 7ch;
    min-block-size: var(--control-height);
    padding-block: 4px;
  }
}
</style>
