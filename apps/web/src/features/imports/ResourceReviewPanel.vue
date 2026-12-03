<script setup lang="ts">
import { computed } from "vue";
import { makeReviewMatcher } from "@/domain/imports/resource-reviews.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import TaskSurface from "@/features/tasks/TaskSurface.vue";
import ResourceReviewCard from "./ResourceReviewCard.vue";
import type { useResourceReviews } from "./use-resource-reviews.ts";

const props = defineProps<{ reviews: ReturnType<typeof useResourceReviews> }>();
const {
  page,
  pages,
  state,
  busy,
  collapsed,
  status,
  loadError,
  toggle,
  resolve,
} = props.reviews;
const catalog = useCatalogStore();
const matcher = computed(() => makeReviewMatcher(catalog.saved));
</script>

<template>
  <TaskSurface
    v-if="state.total || loadError"
    id="task-reviews"
    class="source-reviews"
    :title="'待核对（' + state.total + '）'"
  >
    <template #heading>
      <button
        type="button"
        :aria-expanded="!collapsed"
        aria-controls="importReviewResults"
        :aria-label="collapsed ? '展开待核对' : '收起待核对'"
        @click="toggle"
      >
        {{ collapsed ? "展开" : "收起" }}
      </button>
    </template>
    <div id="importReviewResults" :hidden="collapsed">
      <ResourceReviewCard
        v-for="item in state.items"
        :key="item.id"
        :review="item"
        :matcher="matcher"
        :busy="busy.has(item.id)"
        @resolve="resolve(item.id, $event)"
      />
      <p v-if="!state.items.length && state.total" class="field-help">
        暂无待核对资源。
      </p>
      <nav
        v-if="state.total"
        class="resource-pagination"
        aria-label="待核对资源分页"
      >
        <span>{{ page }} / {{ pages }} 页</span>
        <button type="button" :disabled="page <= 1" @click="page--">
          上一页
        </button>
        <button type="button" :disabled="page >= pages" @click="page++">
          下一页
        </button>
      </nav>
      <p class="field-help" role="status">{{ loadError || status }}</p>
    </div>
  </TaskSurface>
</template>

<style scoped>
@layer components {
  .source-reviews {
    margin-block-start: 20px;
  }
  .field-help {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .field-help:empty {
    display: none;
  }
  .resource-pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 10px;
    border-block-start: 1px solid var(--line);
  }
}
</style>
