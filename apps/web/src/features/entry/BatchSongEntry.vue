<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { RecordingResult } from "../../domain/entry/record-songs.ts";
import { parseSongCsv, songCsvTemplate } from "../../domain/entry/song-csv.ts";
import type { SongEntry } from "../../domain/entry/song-csv.ts";
import { errorMessage } from "../../services/api/http.ts";
import EntryActionRow from "./EntryActionRow.vue";

const props = defineProps<{
  active: boolean;
  save: (entries: readonly SongEntry[]) => Promise<RecordingResult>;
}>();
const emit = defineEmits<{ saved: [result: RecordingResult] }>();
const templateFile =
  "data:text/csv;charset=utf-8," + encodeURIComponent(songCsvTemplate);
const file = useTemplateRef("file");
const records = shallowRef<readonly SongEntry[]>([]);
const preview = ref("未选择文件"),
  status = ref(""),
  busy = ref(false),
  paused = ref(false),
  drag = ref(false);
let cursor = 0,
  added = 0,
  pending = 0,
  fileRevision = 0,
  mounted = true;
let resume: (() => void) | undefined;
const totals = () => ({ added, pending });
function clearPreview(message = "未选择文件") {
  fileRevision++;
  records.value = [];
  cursor = added = pending = 0;
  preview.value = message;
  if (file.value) file.value.value = "";
}

watch(
  () => props.active,
  (visible) => {
    if (visible || busy.value) return;
    clearPreview();
    status.value = "";
  },
);
onBeforeUnmount(() => {
  mounted = false;
  fileRevision++;
  resume?.();
});

async function load(selected?: File) {
  if (!selected || busy.value) return;
  clearPreview("正在读取…");
  status.value = "";
  const revision = fileRevision;
  try {
    const rows = parseSongCsv(await selected.text());
    if (revision !== fileRevision) return;
    records.value = rows;
    preview.value = rows.length
      ? "已读取 " + rows.length + " 首歌曲"
      : "没有有效数据，请检查歌曲名称列；歌手/乐队、企划、组合可留空。";
  } catch (error) {
    if (revision === fileRevision) preview.value = errorMessage(error);
  }
}
function pick(event: Event) {
  if (event.target instanceof HTMLInputElement)
    void load(event.target.files?.[0]);
}
function drop(event: DragEvent) {
  drag.value = false;
  void load(
    [...(event.dataTransfer?.files ?? [])].find((item) =>
      item.name.toLowerCase().endsWith(".csv"),
    ),
  );
}

function togglePause() {
  paused.value = !paused.value;
  if (!paused.value) resume?.();
  status.value = paused.value
    ? "已暂停，继续后接着添加剩余歌曲。"
    : "正在继续添加歌曲…";
}
async function submit() {
  if (busy.value || !records.value.length) return;
  busy.value = true;
  const queued = records.value;
  try {
    while (mounted && cursor < queued.length) {
      if (paused.value)
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      resume = undefined;
      if (!mounted) return;
      const end = Math.min(queued.length, cursor + 10);
      const next = await props.save(queued.slice(cursor, end));
      added += next.added;
      pending += next.pending;
      cursor = end;
      if (!paused.value)
        status.value = "已处理 " + cursor + " / " + queued.length + " 首歌曲";
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (!mounted) return;
    emit("saved", totals());
    clearPreview("尚未选择文件");
    status.value = "";
  } catch (error) {
    const description = errorMessage(error);
    status.value = cursor
      ? "已添加 " + added + " 首。" + description + "，可继续导入剩余歌曲。"
      : description;
  } finally {
    busy.value = paused.value = false;
  }
}
</script>

<template>
  <form
    method="post"
    data-admin-batch
    aria-labelledby="song-csv-title"
    @submit.prevent="submit"
  >
    <div class="csv-import-head">
      <div>
        <strong id="song-csv-title">上传歌曲清单</strong
        ><small>CSV 包含歌名、歌手、企划、组合，仅歌名必填。</small>
      </div>
      <a :href="templateFile" download="nicokara-import-template.csv"
        >下载模板</a
      >
    </div>
    <label
      for="batchCsvFile"
      class="csv-file-button"
      :class="{ 'drag-over': drag }"
      @dragover.prevent="drag = !busy"
      @dragleave="drag = false"
      @drop.prevent="drop"
    >
      <span>选择或拖入 CSV 文件</span>
      <input
        id="batchCsvFile"
        ref="file"
        type="file"
        name="csv"
        accept=".csv,text/csv"
        :disabled="busy"
        @change="pick"
      />
    </label>
    <div id="batchCsvPreview" class="csv-preview" role="status">
      {{ preview }}
    </div>
    <EntryActionRow>
      <small id="batchSongStatus" role="status">{{ status }}</small>
      <button
        id="batchCsvImport"
        type="submit"
        class="primary-button"
        :disabled="busy || !records.length"
      >
        导入清单
      </button>
      <button
        v-if="busy"
        type="button"
        class="primary-button"
        @click="togglePause"
      >
        {{ paused ? "继续添加" : "暂停添加" }}
      </button>
    </EntryActionRow>
  </form>
</template>

<style scoped>
@layer components {
  .csv-import-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-block-end: 10px;
  }
  .csv-import-head small {
    display: block;
    color: var(--muted);
  }
  .csv-preview {
    margin-block-start: 8px;
    color: var(--secondary);
  }
  .csv-file-button {
    position: relative;
    display: grid;
    gap: 2px;
    padding: 12px;
    border: 1px dashed var(--field-line);
    border-radius: var(--control-radius);
    background: var(--subtle);
    cursor: pointer;
  }
  .csv-file-button input {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .csv-file-button:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .csv-file-button.drag-over {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
}
</style>
