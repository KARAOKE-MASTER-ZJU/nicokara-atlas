<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from "vue";
import type { Song, SongVersion } from "../../domain/catalog/model.ts";
import type { ManualIntent } from "../../services/api/tasks-client.ts";
import { errorMessage } from "../../services/api/http.ts";

const props = defineProps<{
  track: Song;
  versions: readonly SongVersion[];
  target?: string;
  submit: (intent: ManualIntent) => Promise<unknown>;
}>();
const emit = defineEmits<{ close: [] }>();
const draft = ref(""),
  versionId = ref(
    props.versions.length === 1 ? (props.versions[0]?.id ?? "") : "",
  );
const submitting = ref(false),
  status = ref("");
const links = useTemplateRef("links");
onMounted(() => links.value?.focus());

async function submitLinks() {
  if (submitting.value) return;
  if (props.target !== props.track.id) {
    status.value = "请只选中当前目标歌曲后再提交。";
    return;
  }
  const urls = draft.value.trim().split(/\s+/u).filter(Boolean);
  if (!urls.length || urls.length > 50) {
    status.value = "请输入 1 至 50 个视频链接，每行一个。";
    return;
  }
  if (props.versions.length > 1 && !versionId.value) {
    status.value = "请选择原唱。";
    return;
  }
  submitting.value = true;
  status.value = "正在提交…";
  try {
    const task = await props.submit({
      trackId: props.track.id,
      versionId: versionId.value || null,
      urls,
    });
    if (!task) {
      status.value = "提交未完成，请重试。";
      return;
    }
    status.value =
      "已提交 " +
      urls.length +
      " 个链接，资源将在后台直接添加到所选歌曲，关闭网页后仍会继续。";
    draft.value = "";
  } catch (error) {
    status.value = errorMessage(error);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <form
    class="manual-resource-form"
    data-manual-resource-form
    @submit.prevent="submitLinks"
  >
    <h3>为「{{ track.title }}」添加资源</h3>
    <label for="manual-resource-version"
      >原唱
      <select
        id="manual-resource-version"
        v-model="versionId"
        :required="versions.length > 1"
        :disabled="submitting"
      >
        <option v-if="!versions.length" value="">待确认原唱（自动创建）</option>
        <option v-else-if="versions.length > 1" value="">请选择原唱</option>
        <option
          v-for="version in versions"
          :key="version.id"
          :value="version.id"
        >
          {{ version.displayName }}
        </option>
      </select>
    </label>
    <label for="manual-resource-links"
      >Bilibili 视频链接
      <textarea
        id="manual-resource-links"
        ref="links"
        v-model="draft"
        rows="5"
        required
        :disabled="submitting"
        placeholder="每行一个视频链接，最多 50 个"
        aria-describedby="manual-resource-help"
      ></textarea>
    </label>
    <p id="manual-resource-help" class="field-help">
      直接添加到所选歌曲，不做内容筛选或歌曲匹配，只识别 On/Off Vocal。未指定分
      P 时添加全部分 P；链接带 ?p= 时只添加该分
      P。已有资源不会重复添加；无法判断人声时保留资源，标为未标注 Vocal。
    </p>
    <div class="task-action-buttons">
      <button type="submit" :disabled="submitting">
        {{ submitting ? "正在提交…" : "添加到这首歌" }}
      </button>
      <button
        type="button"
        data-manual-resource-close
        :disabled="submitting"
        @click="emit('close')"
      >
        关闭
      </button>
    </div>
    <p role="status" data-manual-resource-status>{{ status }}</p>
  </form>
</template>

<style scoped>
@layer components {
  .manual-resource-form {
    display: grid;
    padding: 12px 14px;
    gap: 8px;
    background: var(--subtle);
    border-block-end: 1px solid var(--line);
  }
  .manual-resource-form label {
    display: grid;
    gap: 5px;
    min-inline-size: 0;
  }
  .manual-resource-form textarea {
    min-block-size: 90px;
  }
  .task-action-buttons {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .field-help {
    color: var(--muted);
    font-size: var(--text-small);
  }
}
</style>
