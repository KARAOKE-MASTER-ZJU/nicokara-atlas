<script setup lang="ts">
import { computed } from "vue";
import { relatedTagIds } from "../../domain/library/edit-tags.ts";
import type { Song } from "../../domain/catalog/model.ts";
import { useEditingStore } from "./editing-store.ts";
import { useNotice } from "../../composables/notice.ts";
import { errorMessage } from "../../services/api/http.ts";

const props = defineProps<{ song: Song }>();
const emit = defineEmits<{ toggle: [] }>();
const edit = useEditingStore(),
  notify = useNotice();
const tags = computed(() =>
  relatedTagIds(
    props.song,
    edit.index.versionsBySong.get(props.song.id) ?? [],
    edit.index.tags,
  ).flatMap((id) => {
    const tag = edit.index.tags.get(id);
    return tag ? [tag] : [];
  }),
);
function remove(id: string) {
  try {
    edit.change(({ data }) => {
      const versions = data.versions.filter(
        (item) => item.trackId === props.song.id,
      );
      const versionIds = new Set(versions.map((item) => item.id));
      const items = [
        ...data.tracks.filter((item) => item.id === props.song.id),
        ...versions,
        ...data.videos.filter((item) => versionIds.has(item.songVersionId)),
      ];
      for (const item of items)
        item.tagIds = item.tagIds.filter((tag) => tag !== id);
    });
  } catch (error) {
    notify(errorMessage(error));
  }
}
</script>

<template>
  <div class="song-edit-tags">
    <span v-for="tag in tags" :key="tag.id" class="song-edit-tag"
      >{{ tag.name }}
      <button
        type="button"
        :data-remove-song-tag="tag.id"
        :aria-label="'移除标签：' + tag.name"
        :disabled="edit.busy"
        @click="remove(tag.id)"
      >
        ×
      </button>
    </span>
    <button
      type="button"
      class="text-button"
      :data-inline-tag="song.id"
      :disabled="edit.busy"
      :aria-expanded="edit.inline?.id === song.id && edit.inline.mode === 'tag'"
      @click="emit('toggle')"
    >
      ＋ 标签
    </button>
  </div>
</template>

<style scoped>
@layer components {
  .song-edit-tags {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-block-start: 6px;
  }
  .song-edit-tag {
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
  .song-edit-tag button {
    min-block-size: 24px;
    padding: 0 5px;
    border-color: transparent;
    background: transparent;
    flex: none;
  }
  [data-inline-tag] {
    min-block-size: 28px;
    padding: 2px 8px;
    border: 1px dashed var(--accent-border);
    border-radius: 5px;
  }
}
</style>
