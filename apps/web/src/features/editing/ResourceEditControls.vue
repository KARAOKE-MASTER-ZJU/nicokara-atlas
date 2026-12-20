<script setup lang="ts">
import type { Resource } from "@/domain/catalog/model.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";
import {
  deletionFor,
  deleteCatalogItems,
} from "@/domain/library/edit-songs.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";

// 资源没有分类可编辑（人声拖到资源上改的是字段）；这里只有关键词、移动与删除（删除要受信任账号）
const props = defineProps<{ resource: Resource }>();
const edit = useEditingStore(),
  ui = useEditingUi(),
  account = useAccountStore(),
  notify = useNotice();
function change(operation: Parameters<typeof edit.change>[0]) {
  try {
    edit.change(operation);
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
function toggleKeywords() {
  try {
    edit.toggleInline(props.resource.id, "keywords");
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}
function removeVideo() {
  change((next) => {
    deleteCatalogItems(
      next.data,
      deletionFor(next.data, [{ kind: "video", id: props.resource.id }]),
    );
  });
}
</script>

<template>
  <div class="video-edit-actions">
    <button
      type="button"
      :data-edit-video-keywords="resource.id"
      :disabled="edit.busy"
      :aria-expanded="
        edit.inline?.mode === 'keywords' && edit.inline.id === resource.id
      "
      title="关键词：只用于搜索"
      @click="toggleKeywords"
    >
      关键词
    </button>
    <button
      type="button"
      :data-move-video="resource.id"
      :disabled="edit.busy"
      aria-label="移动资源到其他歌曲"
      @click="ui.show({ kind: 'resource', id: resource.id })"
    >
      移动
    </button>
    <button
      v-if="account.canCurate"
      type="button"
      class="text-button video-delete"
      :data-delete-video="resource.id"
      aria-label="删除资源"
      :disabled="edit.busy"
      title="删除资源"
      @click="removeVideo"
    >
      删除
    </button>
  </div>
</template>

<style scoped>
@layer components {
  .video-edit-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px 7px;
    flex-wrap: wrap;
  }
  .video-edit-actions button {
    padding-inline: 7px;
  }
  .video-delete {
    color: var(--danger);
  }
  .video-delete:hover:not(:disabled) {
    color: var(--danger);
    background: var(--danger-soft);
  }
}
</style>
