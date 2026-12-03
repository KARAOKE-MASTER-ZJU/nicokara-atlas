<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import { useNotice } from "@/composables/notice.ts";
import type { CatalogSnapshot } from "@/domain/catalog/model.ts";
import { conflictKey } from "@/domain/library/sync-merge.ts";
import type { ConflictChoice } from "@/domain/library/sync-merge.ts";
import { errorMessage } from "@/services/api/http.ts";
import { saveVersion } from "@/services/storage/catalog-history.ts";
import type {
  ConflictBackup,
  ConflictResolution,
  ConflictReview,
} from "@/services/sync/library-sync.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { downloadLibraryBackup } from "@/features/backup/download-library-backup.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { useEditingStore } from "@/features/editing/editing-store.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import ConflictFields from "./ConflictFields.vue";
const props = defineProps<{
  inspect: () => Promise<ConflictReview>;
  resolve: (
    resolution: ConflictResolution,
    backup: ConflictBackup,
  ) => Promise<boolean>;
}>();
const catalog = useCatalogStore(),
  edit = useEditingStore(),
  account = useAccountStore(),
  favorites = useFavoritesStore();
const notify = useNotice();
const open = ref(false),
  pending = ref(false),
  issue = ref(""),
  note = ref("");
const review = shallowRef<ConflictReview>();
const picks = shallowRef<ReadonlyMap<string, "local" | "remote">>(new Map());
let sequence = 0;
const summary = computed(
  () =>
    issue.value ||
    note.value ||
    (!review.value
      ? "正在读取云端摘要…"
      : review.value.conflicts.length
        ? "仅下列字段需要确认；其余修改将自动合并。"
        : "摘要已读取。歌曲和资源数量相同，也可能存在内容修改。"),
);

async function show() {
  if (edit.active || edit.busy) {
    notify("请先保存或取消当前操作");
    return;
  }
  const current = ++sequence;
  review.value = undefined;
  picks.value = new Map();
  issue.value = note.value = "";
  open.value = true;
  try {
    const result = await props.inspect();
    if (current === sequence && open.value) review.value = result;
  } catch (error) {
    if (current === sequence && open.value)
      issue.value = "无法载入云端：" + errorMessage(error);
  }
}

async function download() {
  const owner = account.profile?.username;
  if (!owner || pending.value) return;
  try {
    const ids = await favorites.favoritesForSnapshot(owner);
    if (!open.value) return;
    downloadLibraryBackup(catalog.saved, ids, owner);
    issue.value = "";
    note.value = "已下载本机完整备份。";
  } catch (error) {
    issue.value = "下载失败：" + errorMessage(error);
  }
}

async function commit(use: "remote" | "fields") {
  const selected = review.value,
    owner = account.profile?.username;
  if (pending.value || !selected || !owner) return;
  const choices = new Map<string, ConflictChoice>();
  if (use === "fields") {
    for (const field of selected.conflicts) {
      const side = picks.value.get(conflictKey(field));
      if (!side) return;
      choices.set(conflictKey(field), {
        use: side,
        local: field.local,
        remote: field.remote,
      });
    }
  }
  const backup = async (reason: string, snapshot: CatalogSnapshot) => {
    const ids = await favorites.favoritesForSnapshot(owner);
    await saveVersion(reason, snapshot, ids, owner);
  };
  pending.value = true;
  issue.value = note.value = "";
  try {
    const synced = await props.resolve(
      use === "remote" ? { use } : { use, choices },
      backup,
    );
    open.value = false;
    if (use === "fields")
      notify(synced ? "冲突已合并并同步" : "合并已保留在本机，请查看同步状态");
  } catch (error) {
    issue.value = errorMessage(error);
  } finally {
    pending.value = false;
  }
}

defineExpose({ show });
</script>

<template>
  <AppDialog
    v-if="open"
    v-model="open"
    title="云端曲库已有更新"
    wide
    protect
    :pending="pending"
  >
    <p>本机修改已保留，请核对本机和云端的数据。</p>
    <div class="conflict-comparison">
      <section>
        <span>本机曲库</span
        ><strong
          >{{ catalog.saved.tracks.length.toLocaleString("zh-CN") }}
          <small>首歌曲</small></strong
        >
        <p>
          {{ catalog.saved.videos.length.toLocaleString("zh-CN") }} 个资源 ·
          含未同步修改
        </p>
      </section>
      <section>
        <span>云端曲库</span
        ><strong data-conflict-tracks>{{
          review
            ? review.remote.document.tracks.length.toLocaleString("zh-CN") +
              " 首歌曲"
            : "读取中…"
        }}</strong>
        <p data-conflict-videos>
          {{
            review
              ? review.remote.document.videos.length.toLocaleString("zh-CN") +
                " 个资源 · 最新云端版本"
              : "正在获取最新数据"
          }}
        </p>
      </section>
    </div>
    <p
      class="backup-preview"
      :class="{ 'sync-issue': issue }"
      data-conflict-summary
      role="status"
    >
      {{ summary }}
    </p>
    <ConflictFields
      v-if="review?.conflicts.length"
      v-model="picks"
      :conflicts="review.conflicts"
      :remote="review.remote.document"
      :disabled="pending"
      @merge="commit('fields')"
    />
    <section class="backup-section">
      <div class="backup-section-title">
        <span class="backup-step">01</span>
        <div>
          <h3>使用云端版本</h3>
          <p>
            先自动保存本机副本，再替换此设备的曲库。原数据可从本机版本历史恢复。
          </p>
        </div>
      </div>
      <button
        type="button"
        class="primary-button"
        data-conflict-load
        :disabled="!review || pending"
        @click="commit('remote')"
      >
        备份本机并载入云端
      </button>
    </section>
    <section class="backup-section">
      <div class="backup-section-title">
        <span class="backup-step">02</span>
        <div>
          <h3>暂时保留本机版本</h3>
          <p>继续查看本机数据，未同步修改将保留，等待之后处理。</p>
        </div>
      </div>
      <button
        type="button"
        data-conflict-keep
        :disabled="pending"
        @click="open = false"
      >
        暂不处理，保留本机
      </button>
    </section>
    <template #actions>
      <div class="dialog-leading conflict-download-note">
        <strong>另存一份完整副本</strong
        ><small class="dialog-hint">下载 JSON 文件</small>
      </div>
      <button
        type="button"
        data-conflict-backup
        :disabled="pending"
        @click="download"
      >
        下载备份 ↓
      </button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .conflict-comparison {
    display: grid;
    gap: 9px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .conflict-comparison section {
    min-inline-size: 0;
    padding: 9px;
    background: var(--subtle);
  }
  .backup-section {
    min-inline-size: 0;
    display: grid;
    gap: 8px;
    border-block-start: 1px solid var(--line);
    padding-block-start: 12px;
  }
  .backup-preview {
    font-size: var(--text-small);
  }
  .conflict-download-note small {
    display: block;
  }
  p.sync-issue {
    color: var(--danger);
  }
  @media (max-width: 395px) {
    .conflict-comparison {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
