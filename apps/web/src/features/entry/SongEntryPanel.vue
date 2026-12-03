<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { recordSongs } from "@/domain/entry/record-songs.ts";
import type { RecordingResult } from "@/domain/entry/record-songs.ts";
import type { SongEntry } from "@/domain/entry/song-csv.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import TaskSurface from "@/features/tasks/TaskSurface.vue";
import BatchSongEntry from "./BatchSongEntry.vue";
import SingleSongEntry from "./SingleSongEntry.vue";

const props = defineProps<{ active: boolean; visible: boolean }>();
const emit = defineEmits<{ review: [] }>();
const account = useAccountStore(),
  catalog = useCatalogStore(),
  edit = useEditingStore();
const mode = ref<"single" | "batch">("single"),
  saved = ref("");
let mounted = true;
onBeforeUnmount(() => {
  mounted = false;
});
watch(
  () => props.active,
  (current) => {
    if (!current) choose("single");
  },
);

function choose(next: typeof mode.value) {
  mode.value = next;
  saved.value = "";
}

function save(entries: readonly SongEntry[]) {
  const owner = account.epoch;
  return catalog.updateLocal((current) => {
    if (
      !mounted ||
      account.epoch !== owner ||
      !account.profile ||
      account.profile.mustChangePassword
    )
      throw new Error("请先登录");
    if (edit.active || edit.busy) throw new Error("请先保存或退出编辑模式");
    return recordSongs(current, entries, () => crypto.randomUUID());
  });
}

function published(result: RecordingResult) {
  if (!props.active) return;
  saved.value =
    "已添加 " +
    result.added +
    " 首歌曲" +
    (result.pending ? "，其中 " + result.pending + " 首同名歌曲待核对" : "") +
    (mode.value === "batch" ? "。" : "");
  if (result.pending && props.visible) emit("review");
}
</script>

<template>
  <TaskSurface
    id="task-add-song"
    class="song-entry-panel"
    title="添加歌曲"
    heading-id="song-entry-title"
  >
    <template #heading>
      <div class="entry-mode-switch" role="group" aria-label="歌曲录入方式">
        <button
          type="button"
          data-entry-mode="single"
          :aria-pressed="mode === 'single'"
          @click="choose('single')"
        >
          单首
        </button>
        <button
          type="button"
          data-entry-mode="batch"
          :aria-pressed="mode === 'batch'"
          @click="choose('batch')"
        >
          批量
        </button>
      </div>
    </template>
    <SingleSongEntry
      :hidden="mode !== 'single'"
      :active="active"
      :save="save"
      @saved="published"
    />
    <BatchSongEntry
      :hidden="mode !== 'batch'"
      :active="active"
      :save="save"
      @saved="published"
    />
    <div id="adminSaved" class="saved" role="status">{{ saved }}</div>
  </TaskSurface>
</template>

<style scoped>
@layer components {
  .entry-mode-switch {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--subtle);
  }
  .entry-mode-switch > button {
    min-block-size: 28px;
    padding: 5px 14px;
    border: 1px solid transparent;
    background: transparent;
    white-space: nowrap;
  }
  .entry-mode-switch > button[aria-pressed="true"] {
    background: var(--surface);
    color: var(--accent);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.08);
  }
  .saved:not(:empty) {
    margin-block-start: 8px;
    color: var(--success);
  }
}
</style>
