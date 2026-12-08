<script setup lang="ts">
import { computed } from "vue";
import { songCategories } from "@/domain/library/edit-categories.ts";
import type { Song } from "@/domain/catalog/model.ts";
import { useEditingStore } from "./editing-store.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";

// 歌曲上的分类：加分类时会连同上级一起加上，这里每个都可以单独去掉
const props = defineProps<{ song: Song }>();
const emit = defineEmits<{ toggle: [] }>();
const edit = useEditingStore(),
  notify = useNotice();
const categories = computed(() =>
  edit.draft ? songCategories(edit.draft.data, props.song.categoryIds) : [],
);
function remove(id: string) {
  try {
    edit.change(({ data }) => {
      const song = data.songs.find((item) => item.id === props.song.id);
      if (song)
        song.categoryIds = song.categoryIds.filter((item) => item !== id);
    });
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
</script>

<template>
  <div class="song-edit-categories">
    <span
      v-for="category in categories"
      :key="category.id"
      class="song-edit-category"
      :title="category.path"
      >{{ category.name }}
      <button
        type="button"
        :data-remove-song-category="category.id"
        :aria-label="'移除分类：' + category.path"
        :disabled="edit.busy"
        @click="remove(category.id)"
      >
        ×
      </button>
    </span>
    <button
      type="button"
      class="text-button"
      :data-inline-category="song.id"
      :disabled="edit.busy"
      :aria-expanded="
        edit.inline?.id === song.id && edit.inline.mode === 'category'
      "
      @click="emit('toggle')"
    >
      ＋ 分类
    </button>
  </div>
</template>

<style scoped>
@layer components {
  .song-edit-categories {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-block-start: 6px;
  }
  .song-edit-category {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--secondary);
    font-size: var(--text-small);
    max-inline-size: 100%;
    min-inline-size: 0;
    overflow-wrap: anywhere;
    border-radius: 5px;
    padding: 2px 4px 2px 8px;
    border: 1px solid var(--line);
    background: var(--hover);
  }
  .song-edit-category button {
    min-block-size: 24px;
    padding: 0 5px;
    border-color: transparent;
    background: transparent;
    flex: none;
  }
  [data-inline-category] {
    min-block-size: 28px;
    padding: 2px 8px;
    border: 1px dashed var(--accent-border);
    border-radius: 5px;
  }
}
</style>
