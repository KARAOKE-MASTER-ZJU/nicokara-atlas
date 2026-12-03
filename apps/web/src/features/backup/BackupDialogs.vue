<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { parse } from "@atlas/shared/rules/backup-data";
import type { AtlasBackup } from "@atlas/shared/rules/backup-data";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { listVersions } from "@/services/storage/catalog-history.ts";
import type { HistorySummary } from "@/services/storage/catalog-history.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import HistoryList from "./HistoryList.vue";
import { useLibraryRestore } from "./use-library-restore.ts";
import { downloadLibraryBackup } from "./download-library-backup.ts";

const emit = defineEmits<{ restored: [pageSize?: number] }>();
const account = useAccountStore(),
  catalog = useCatalogStore(),
  favorites = useFavoritesStore(),
  notify = useNotice();
const { restoreBackup, restoreHistory } = useLibraryRestore();
const mode = ref<"backup" | "history" | null>(null);
const open = computed({
  get: () => mode.value !== null,
  set: (value) => {
    if (!value) mode.value = null;
  },
});
const busy = ref(false),
  loading = ref(false),
  issue = ref("");
const filename = ref(""),
  preview = ref(""),
  previewError = ref(false);
const candidate = shallowRef<AtlasBackup | null>(null);
const history = shallowRef<HistorySummary[]>([]);
let sequence = 0;
const initialHint = "恢复前会自动备份当前曲库。";

function show() {
  sequence++;
  candidate.value = null;
  filename.value = "";
  preview.value = initialHint;
  previewError.value = false;
  mode.value = "backup";
}

async function download() {
  const owner = account.profile?.username;
  if (!owner || busy.value) return;
  busy.value = true;
  try {
    if (catalog.state === "loading") throw new Error("请等待曲库载入完成");
    const ids = await favorites.favoritesForSnapshot(owner);
    downloadLibraryBackup(catalog.saved, ids, owner);
    preview.value = "完整备份已下载。";
    previewError.value = false;
  } catch (error) {
    previewError.value = true;
    preview.value = "导出失败：" + errorMessage(error);
  } finally {
    busy.value = false;
  }
}

async function selectFile(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const file = event.target.files?.[0];
  candidate.value = null;
  const current = ++sequence;
  previewError.value = false;
  filename.value = file?.name ?? "";
  preview.value = file ? "正在读取备份…" : initialHint;
  if (!file) return;
  try {
    if (file.size > 50 * 1024 * 1024) throw new Error("备份文件超过 50 MB");
    const data = parse(JSON.parse(await file.text()));
    if (current !== sequence || mode.value !== "backup") return;
    candidate.value = data;
    const library = data.library;
    const owner = data.favoritesOwner === account.profile?.username;
    preview.value =
      library.tracks.length +
      " 首歌曲、" +
      library.versions.length +
      " 个原唱、" +
      library.videos.length +
      " 个资源、" +
      library.tags.length +
      " 个标签、" +
      data.favorites.length +
      " 项收藏。恢复将替换当前曲库，并尝试同步云端。" +
      (owner
        ? "收藏恢复到本机，不自动写入云端收藏。"
        : "收藏属于其他用户，将保留当前收藏。");
  } catch (error) {
    if (current !== sequence) return;
    previewError.value = true;
    preview.value = "无法恢复：" + errorMessage(error);
  }
}

async function fromFile() {
  const data = candidate.value;
  if (!data || busy.value) return;
  busy.value = true;
  try {
    await restoreBackup(data);
    open.value = false;
    emit("restored", data.preferences.pageSize);
    notify("已恢复到本机，云端同步状态见顶栏");
  } catch (error) {
    previewError.value = true;
    preview.value = "恢复失败：" + errorMessage(error);
  } finally {
    busy.value = false;
  }
}

async function showHistory() {
  issue.value = "";
  history.value = [];
  mode.value = "history";
  loading.value = true;
  try {
    history.value = await listVersions();
  } catch {
    issue.value = "无法读取版本历史";
  } finally {
    loading.value = false;
  }
}

async function fromHistory(id: number) {
  if (busy.value || !window.confirm("恢复此版本？当前状态会先自动备份。"))
    return;
  busy.value = true;
  issue.value = "";
  try {
    await restoreHistory(id);
    open.value = false;
    emit("restored");
    notify("已恢复到本机，云端同步状态见顶栏");
  } catch (error) {
    issue.value = "无法恢复版本：" + errorMessage(error);
  } finally {
    busy.value = false;
  }
}

defineExpose({ show });
</script>

<template>
  <AppDialog
    v-if="mode === 'backup'"
    key="backup"
    v-model="open"
    title="备份与恢复"
    :dirty="Boolean(candidate)"
    :pending="busy"
  >
    <div class="backup-stats">
      <div>
        <strong>{{
          catalog.saved.tracks.length.toLocaleString("zh-CN")
        }}</strong
        ><span>歌曲</span>
      </div>
      <div>
        <strong>{{
          catalog.saved.videos.length.toLocaleString("zh-CN")
        }}</strong
        ><span>资源</span>
      </div>
      <div>
        <strong>{{ favorites.favoriteIds.size.toLocaleString("zh-CN") }}</strong
        ><span>收藏曲目</span>
      </div>
    </div>
    <section class="backup-section backup-export">
      <div>
        <h3>下载完整备份</h3>
        <p>曲库、资源、标签与本机设置</p>
      </div>
      <button
        type="button"
        class="primary-button backup-button"
        data-backup-export
        :disabled="busy"
        @click="download"
      >
        下载 JSON
      </button>
    </section>
    <section class="backup-section">
      <h3>从备份文件恢复</h3>
      <label class="backup-file-picker"
        ><span>{{ filename || "选择备份文件" }}</span
        ><small>JSON · 最大 50 MB</small>
        <input
          type="file"
          accept=".json,application/json"
          data-backup-file
          aria-label="选择完整 JSON 备份"
          :disabled="busy"
          @change="selectFile"
        />
      </label>
      <p
        class="backup-preview"
        :class="{ 'preview-error': previewError }"
        data-backup-preview
        role="status"
      >
        {{ preview }}
      </p>
    </section>
    <template #actions>
      <button
        type="button"
        class="text-button dialog-leading"
        data-backup-history
        :disabled="busy"
        @click="showHistory"
      >
        查看本机版本历史 <span aria-hidden="true">→</span>
      </button>
      <button
        type="button"
        class="primary-button backup-button"
        data-backup-restore
        :disabled="!candidate || busy"
        @click="fromFile"
      >
        确认恢复
      </button>
    </template>
  </AppDialog>
  <AppDialog
    v-else-if="mode === 'history'"
    key="history"
    v-model="open"
    title="本机版本历史"
    wide
    :pending="busy"
  >
    <p v-if="loading" role="status">正在读取备份…</p>
    <HistoryList
      v-else-if="!issue || history.length"
      :items="history"
      :busy="busy"
      @restore="fromHistory"
    />
    <StatusMessage :text="issue" tone="error" />
    <template #actions="{ dismiss }"
      ><button
        type="button"
        data-history-close
        :disabled="busy"
        @click="dismiss"
      >
        关闭
      </button></template
    >
  </AppDialog>
</template>

<style scoped>
@layer components {
  .backup-stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--subtle);
    text-align: center;
  }
  .backup-stats div {
    padding: 12px 10px;
  }
  .backup-stats strong {
    display: block;
    font-size: 1rem;
  }
  .backup-stats div + div {
    border-inline-start: 1px solid var(--line);
  }
  .backup-stats span {
    display: block;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .backup-section {
    display: grid;
    gap: 10px;
    border-block-start: 1px solid var(--line);
    padding-block-start: 14px;
  }
  .backup-export {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    border-block-start: 0;
    padding-block-start: 0;
  }
  .backup-section h3 {
    font-size: var(--text-body);
    font-weight: 600;
  }
  .backup-section p {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .backup-section p.preview-error {
    color: var(--danger);
  }
  .backup-button {
    min-block-size: 36px;
    padding-inline: 16px;
    font-size: var(--text-body);
    white-space: nowrap;
  }
  .backup-file-picker {
    position: relative;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 14px 16px;
    border: 1.5px dashed var(--field-line);
    border-radius: 8px;
    background: var(--subtle);
    font-weight: 500;
    cursor: pointer;
  }
  .backup-file-picker input {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .backup-file-picker:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .backup-file-picker small {
    flex: none;
    color: var(--muted);
    font-weight: 400;
  }
  .backup-file-picker:hover {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
}
</style>
