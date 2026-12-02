<script setup lang="ts">
import type { LibraryConflict } from "@atlas/shared/rules/library-changes";
import type { CatalogSnapshot } from "../../domain/catalog/model.ts";
import { conflictKey } from "../../domain/library/sync-merge.ts";

defineProps<{
  conflicts: readonly LibraryConflict[];
  remote: CatalogSnapshot;
  disabled: boolean;
}>();
const choices = defineModel<ReadonlyMap<string, "local" | "remote">>({
  required: true,
});
const emit = defineEmits<{ merge: [] }>();
const labels: Readonly<Record<string, string>> = {
  tracks: "歌曲",
  versions: "原唱",
  videos: "资源",
  tags: "标签",
  title: "标题",
  note: "备注",
  aliases: "别名",
  tagIds: "标签",
  displayName: "歌手",
  url: "链接",
  name: "名称",
};

function recordName(remote: CatalogSnapshot, issue: LibraryConflict) {
  const item =
    remote[issue.group].find((item) => item.id === issue.id) ??
    issue.local.value;
  for (const key of ["title", "name", "displayName"]) {
    if (item && typeof item === "object" && key in item) {
      const label = (item as Record<string, unknown>)[key];
      if (typeof label === "string" && label) return label;
    }
  }
  return issue.id;
}
function describe(value: LibraryConflict["local"]) {
  if (!Object.hasOwn(value, "value")) return "已移除";
  return typeof value.value === "string"
    ? value.value
    : JSON.stringify(value.value);
}
function pick(issue: LibraryConflict, use: "local" | "remote") {
  const next = new Map(choices.value);
  next.set(conflictKey(issue), use);
  choices.value = next;
}
</script>

<template>
  <section class="conflict-fields" data-conflict-fields>
    <h3>
      逐项处理冲突 <small>{{ conflicts.length }} 项</small>
    </h3>
    <p>互不影响的修改会自动合并。请选择每个冲突字段保留哪一边。</p>
    <div
      v-for="(issue, i) in conflicts"
      :key="conflictKey(issue)"
      class="conflict-field"
    >
      <strong
        >{{ labels[issue.group] || issue.group }} ·
        {{ recordName(remote, issue) }} /
        {{
          issue.field ? labels[issue.field] || issue.field : "整条记录"
        }}</strong
      >
      <div class="conflict-values">
        <span><small>本机</small>{{ describe(issue.local) }}</span>
        <span><small>云端</small>{{ describe(issue.remote) }}</span>
      </div>
      <div
        class="conflict-choice-actions"
        role="group"
        aria-label="选择保留内容"
      >
        <button
          type="button"
          :data-conflict-pick="i"
          data-use="local"
          :aria-pressed="choices.get(conflictKey(issue)) === 'local'"
          :disabled="disabled"
          @click="pick(issue, 'local')"
        >
          保留本机内容
        </button>
        <button
          type="button"
          :data-conflict-pick="i"
          data-use="remote"
          :aria-pressed="choices.get(conflictKey(issue)) === 'remote'"
          :disabled="disabled"
          @click="pick(issue, 'remote')"
        >
          保留云端内容
        </button>
      </div>
    </div>
    <button
      type="button"
      class="primary-button"
      data-conflict-merge
      :disabled="disabled || choices.size !== conflicts.length"
      @click="emit('merge')"
    >
      合并并同步
    </button>
  </section>
</template>

<style scoped>
@layer components {
  .conflict-field {
    padding: 9px;
    background: var(--subtle);
    border-block-start: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  .conflict-values {
    display: grid;
    gap: 9px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin-block: 8px;
  }
  .conflict-values span {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .conflict-values small {
    display: block;
    color: var(--muted);
  }
  .conflict-choice-actions {
    display: flex;
    justify-content: end;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
  }
  .conflict-choice-actions [aria-pressed="true"] {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  @media (max-width: 395px) {
    .conflict-values {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
