<script setup lang="ts">
import type { Resource, Tag } from "@/domain/catalog/model.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import {
  deletionFor,
  deleteCatalogItems,
} from "@/domain/library/edit-songs.ts";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";

const props = defineProps<{
  resource: Resource;
  labels: readonly Tag[];
  variant: "tags" | "actions";
}>();
const account = useAccountStore();
const edit = useEditingStore(),
  ui = useEditingUi(),
  notify = useNotice();
function change(operation: Parameters<typeof edit.change>[0]) {
  try {
    edit.change(operation);
  } catch (error) {
    notify(errorMessage(error));
  }
}
function remove(id: string) {
  change((next) => {
    const item = next.data.videos.find(
      (video) => video.id === props.resource.id,
    );
    if (item) item.tagIds = item.tagIds.filter((tag) => tag !== id);
  });
}
function setReview(review: "reviewed" | "rejected") {
  change((next) => {
    const item = next.data.videos.find(
      (video) => video.id === props.resource.id,
    );
    if (item) item.review = review;
  });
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
  <div v-if="variant === 'actions'" class="video-edit-actions">
    <button
      v-if="account.isAdmin && resource.review !== 'reviewed'"
      type="button"
      :data-approve-video="resource.id"
      :disabled="edit.busy"
      @click="setReview('reviewed')"
    >
      通过
    </button>
    <button
      v-if="account.isAdmin && resource.review !== 'rejected'"
      type="button"
      :data-reject-video="resource.id"
      :disabled="edit.busy"
      title="拒绝后前台不再显示，可在操作历史中撤回"
      @click="setReview('rejected')"
    >
      拒绝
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
      type="button"
      class="video-delete"
      :data-delete-video="resource.id"
      aria-label="删除资源"
      :disabled="edit.busy"
      title="删除资源"
      @click="removeVideo"
    >
      ×
    </button>
  </div>
  <template v-else>
    <span v-for="label in labels" :key="label.id" class="mini-tag editable-tag"
      >{{ label.name }}
      <button
        type="button"
        :disabled="edit.busy"
        :data-remove-video-tag="label.id"
        aria-label="删除标签"
        @click="remove(label.id)"
      >
        ×
      </button>
    </span>
  </template>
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
  .video-delete:hover {
    color: var(--danger);
    background: var(--danger-soft);
  }
  .editable-tag {
    min-inline-size: 0;
    overflow-wrap: anywhere;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--hover);
    padding: 2px 4px 2px 8px;
  }
  .editable-tag button {
    min-block-size: 24px;
    padding: 0 5px;
    border-color: transparent;
    background: transparent;
    flex: none;
  }
}
</style>
