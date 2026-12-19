<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import TagInput from "@/components/ui/TagInput.vue";
import {
  ARTIST_NAME_MAX_LENGTH,
  applyArtistAliases,
  artistDialogListing,
  createArtist,
  deleteArtist,
  hasUnsavedArtistEdit,
  initialExpandedArtistKey,
  validateArtistName,
} from "@/domain/library/edit-artists.ts";
import type { ArtistDialogEntry } from "@/domain/library/edit-artists.ts";
import { normalizeTagList } from "@/domain/library/tag-list.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const props = defineProps<{ pinnedNames?: readonly string[] }>();

const edit = useEditingStore();
const ui = useEditingUi();

const open = ref(true);
const query = ref("");
const creating = ref(false);
const newName = ref("");
const newNameTouched = ref(false);
const expandedKey = ref<string | null>(null);
const editAliases = ref<string[]>([]);
const initialEditAliases = ref<string[]>([]);
const aliasDraft = ref("");
const confirmDelete = ref(false);
const error = ref("");

const searchInput = useTemplateRef("searchInput");
const createNameInput = useTemplateRef("createNameInput");
const createAliasesField = useTemplateRef("createAliasesField");
const rowAliasesField = ref<InstanceType<typeof TagInput> | null>(null);

function setRowAliasesRef(el: unknown) {
  rowAliasesField.value = (el as InstanceType<typeof TagInput> | null) ?? null;
}

const draftData = computed(() => edit.draft?.data ?? null);

const listing = computed(() =>
  draftData.value
    ? artistDialogListing(draftData.value, {
        pinnedNames: props.pinnedNames,
        query: query.value,
      })
    : { pinned: [], rest: [], filtered: [] },
);

const sections = computed(() => {
  if (query.value.trim()) {
    return listing.value.filtered.length
      ? [{ id: "filtered", title: "", entries: listing.value.filtered }]
      : [];
  }
  const result: {
    id: string;
    title: string;
    entries: readonly ArtistDialogEntry[];
  }[] = [];
  if (listing.value.pinned.length) {
    result.push({
      id: "pinned",
      title: "当前歌曲",
      entries: listing.value.pinned,
    });
  }
  if (listing.value.rest.length) {
    result.push({
      id: "rest",
      title: listing.value.pinned.length ? "全部演唱者" : "",
      entries: listing.value.rest,
    });
  }
  return result;
});

// 从歌曲行内编辑进入时，自动展开当前歌曲里第一位没有别名的演唱者
const initialPinned = listing.value.pinned;
const autoKey = initialExpandedArtistKey(initialPinned);
if (autoKey) {
  const target = initialPinned.find((item) => item.key === autoKey);
  if (target) {
    expandedKey.value = target.key;
    editAliases.value = [...target.aliases];
    initialEditAliases.value = [...target.aliases];
  }
}

onMounted(() => {
  if (expandedKey.value) rowAliasesField.value?.focus();
});

const aliasedCount = computed(
  () =>
    draftData.value?.artists.filter((artist) => artist.aliases.length > 0)
      .length ?? 0,
);

const createNameError = computed(() => {
  if (!creating.value || !draftData.value) return "";
  if (!newName.value.trim() && !newNameTouched.value) return "";
  return validateArtistName(draftData.value.artists, newName.value) ?? "";
});

const editorDirty = computed(() =>
  hasUnsavedArtistEdit({
    creating: creating.value,
    expandedKey: expandedKey.value,
    newName: newName.value,
    aliases: editAliases.value,
    initialAliases: initialEditAliases.value,
    aliasDraft: aliasDraft.value,
  }),
);

function blockIfDirty() {
  if (!editorDirty.value) return false;
  error.value = "请先应用或取消当前修改";
  void nextTick(() => {
    if (creating.value) createAliasesField.value?.focus();
    else rowAliasesField.value?.focus();
  });
  return true;
}

function closeEditor() {
  creating.value = false;
  expandedKey.value = null;
  newName.value = "";
  newNameTouched.value = false;
  editAliases.value = [];
  initialEditAliases.value = [];
  aliasDraft.value = "";
  confirmDelete.value = false;
  error.value = "";
}

function openRow(entry: ArtistDialogEntry) {
  if (blockIfDirty()) return;
  if (expandedKey.value === entry.key && !creating.value) {
    closeEditor();
    return;
  }
  creating.value = false;
  expandedKey.value = entry.key;
  editAliases.value = [...entry.aliases];
  initialEditAliases.value = [...entry.aliases];
  aliasDraft.value = "";
  confirmDelete.value = false;
  error.value = "";
  void nextTick(() => rowAliasesField.value?.focus());
}

function openCreate(prefill = "") {
  if (blockIfDirty()) return;
  expandedKey.value = null;
  creating.value = true;
  newName.value = prefill;
  newNameTouched.value = false;
  editAliases.value = [];
  initialEditAliases.value = [];
  aliasDraft.value = "";
  confirmDelete.value = false;
  error.value = "";
  void nextTick(() => {
    if (prefill) createAliasesField.value?.focus();
    else createNameInput.value?.focus();
  });
}

function clearSearch() {
  query.value = "";
  void nextTick(() => searchInput.value?.focus());
}

function commitCreate() {
  error.value = "";
  newNameTouched.value = true;
  if (createNameError.value) {
    createNameInput.value?.focus();
    return;
  }
  if (createAliasesField.value && !createAliasesField.value.commit()) {
    error.value = "单条别名最多 200 字，最多 50 项";
    createAliasesField.value.focus();
    return;
  }
  try {
    edit.change((next) =>
      createArtist(
        next.data,
        newName.value,
        normalizeTagList(editAliases.value),
      ),
    );
    closeEditor();
  } catch (issue) {
    error.value = errorMessage(issue);
  }
}

function commitRow(entry: ArtistDialogEntry) {
  error.value = "";
  if (rowAliasesField.value && !rowAliasesField.value.commit()) {
    error.value = "单条别名最多 200 字，最多 50 项";
    rowAliasesField.value.focus();
    return;
  }
  try {
    edit.change((next) =>
      applyArtistAliases(
        next.data,
        entry.name,
        normalizeTagList(editAliases.value),
      ),
    );
    closeEditor();
  } catch (issue) {
    error.value = errorMessage(issue);
  }
}

function removeRow(entry: ArtistDialogEntry) {
  if (!entry.id) return;
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  const id = entry.id;
  try {
    edit.change((next) => deleteArtist(next.data, id));
    closeEditor();
  } catch (issue) {
    error.value = errorMessage(issue);
  }
}

function closeDialog() {
  ui.close();
}

function finishDialog() {
  if (blockIfDirty()) return;
  ui.close();
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="演唱者别名"
    wide
    :dirty="editorDirty"
    @dismiss="closeDialog"
  >
    <div class="artist-toolbar">
      <div class="artist-search">
        <AtlasIcon name="search" />
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          data-artist-search
          placeholder="搜索演唱者或别名"
          autocomplete="off"
          :disabled="editorDirty"
        />
        <button
          v-if="query && !editorDirty"
          type="button"
          class="icon-button artist-search-clear"
          aria-label="清空"
          @click="clearSearch"
        >
          <AtlasIcon name="close" />
        </button>
      </div>
      <button
        type="button"
        class="new-artist-btn"
        data-artist-new
        @click="openCreate(query.trim())"
      >
        <AtlasIcon name="plus" />新建
      </button>
    </div>

    <div class="artist-sections" data-artist-list>
      <form
        v-if="creating"
        class="artist-editor is-create"
        data-artist-create-form
        @submit.prevent="commitCreate"
        @keydown.esc.prevent.stop="closeEditor"
      >
        <label class="dialog-field">
          名称
          <input
            ref="createNameInput"
            v-model="newName"
            type="text"
            name="artistName"
            data-artist-new-name
            :maxlength="ARTIST_NAME_MAX_LENGTH"
            :class="{ 'is-invalid': !!createNameError }"
            autocomplete="off"
          />
          <span
            v-if="createNameError"
            class="field-error"
            data-artist-name-error
            >{{ createNameError }}</span
          >
        </label>
        <TagInput
          ref="createAliasesField"
          v-model="editAliases"
          v-model:draft="aliasDraft"
          label="别名"
          name="artistAliases"
        />
        <StatusMessage :text="error" tone="error" />
        <div class="artist-editor-actions">
          <button type="button" data-artist-cancel @click="closeEditor">
            取消
          </button>
          <button
            type="submit"
            class="primary-button"
            data-artist-apply
            :disabled="!!createNameError"
          >
            应用
          </button>
        </div>
      </form>

      <template v-if="sections.length">
        <template v-for="section in sections" :key="section.id">
          <div v-if="section.title" class="group-divider">
            {{ section.title }}
          </div>
          <ul class="artist-list">
            <li v-for="entry in section.entries" :key="entry.key">
              <div
                class="artist-row"
                :class="{
                  'is-expanded': expandedKey === entry.key && !creating,
                }"
                :data-artist-row="entry.name"
                @click="openRow(entry)"
              >
                <div class="artist-row-content">
                  <span class="artist-row-name">{{ entry.name }}</span>
                  <span
                    v-if="
                      !(expandedKey === entry.key && !creating) &&
                      entry.aliases.length
                    "
                    class="artist-row-aliases"
                    :title="entry.aliases.join(' / ')"
                    >{{ entry.aliases.join(" / ") }}</span
                  >
                </div>
                <button
                  v-if="!(expandedKey === entry.key && !creating)"
                  type="button"
                  class="row-action-btn"
                  data-artist-edit-btn
                  @click.stop="openRow(entry)"
                >
                  编辑
                </button>
              </div>
              <form
                v-if="expandedKey === entry.key && !creating"
                class="artist-editor"
                data-artist-row-form
                @submit.prevent="commitRow(entry)"
                @keydown.esc.prevent.stop="closeEditor"
              >
                <TagInput
                  :ref="setRowAliasesRef"
                  v-model="editAliases"
                  v-model:draft="aliasDraft"
                  label="别名"
                  name="artistAliases"
                />
                <StatusMessage :text="error" tone="error" />
                <div class="artist-editor-actions">
                  <button
                    v-if="entry.inTable"
                    type="button"
                    class="text-button dialog-danger-action dialog-leading"
                    data-artist-delete
                    @click="removeRow(entry)"
                  >
                    {{ confirmDelete ? "确认删除" : "删除" }}
                  </button>
                  <button type="button" data-artist-cancel @click="closeEditor">
                    取消
                  </button>
                  <button
                    type="submit"
                    class="primary-button"
                    data-artist-apply
                  >
                    应用
                  </button>
                </div>
              </form>
            </li>
          </ul>
        </template>
      </template>

      <div v-else-if="query.trim()" class="artist-empty">
        <span>没有找到「{{ query.trim() }}」</span>
        <button
          type="button"
          class="primary-button"
          data-artist-create-from-query
          @click="openCreate(query.trim())"
        >
          <AtlasIcon name="plus" />新建「{{ query.trim() }}」
        </button>
      </div>
    </div>

    <template #actions>
      <span class="dialog-leading foot-stat"
        >已有别名 {{ aliasedCount }} 位</span
      >
      <button type="button" data-artist-done @click="finishDialog">完成</button>
    </template>
  </AppDialog>
</template>

<style scoped>
@layer components {
  .artist-toolbar {
    position: sticky;
    inset-block-start: -18px;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -18px -20px 0;
    padding: 12px 20px;
    border-block-end: 1px solid var(--line);
    background: var(--surface);
  }
  .artist-search {
    flex: 1;
    min-inline-size: 0;
    display: flex;
    align-items: center;
    gap: 7px;
    min-block-size: 36px;
    padding: 0 10px;
    border: 1px solid var(--field-line);
    border-radius: var(--control-radius);
    background: var(--surface);
  }
  .artist-search:focus-within {
    border-color: var(--accent);
  }
  .artist-search :deep(svg) {
    inline-size: 15px;
    block-size: 15px;
    color: var(--muted);
    flex: none;
  }
  .artist-search input {
    flex: 1;
    min-inline-size: 0;
    border: 0;
    background: transparent;
    outline: none;
    font-size: var(--text-body);
  }
  .artist-search-clear {
    inline-size: 24px;
    block-size: 24px;
    min-block-size: 24px;
    padding: 0;
  }
  .new-artist-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-block-size: 36px;
  }
  .new-artist-btn :deep(svg),
  .artist-empty :deep(svg) {
    inline-size: 14px;
    block-size: 14px;
  }
  .artist-sections {
    margin: -16px -20px -18px;
  }
  .group-divider {
    padding: 7px 20px 5px;
    background: var(--subtle);
    border-block-end: 1px solid var(--line);
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 600;
  }
  .artist-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .artist-list > li + li {
    border-block-start: 1px solid var(--line);
  }
  .artist-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    min-block-size: 48px;
    padding: 10px 20px;
    background: var(--surface);
    cursor: pointer;
  }
  .artist-row:hover,
  .artist-row.is-expanded {
    background: var(--subtle);
  }
  .artist-row-content {
    flex: 1;
    min-inline-size: 0;
    display: grid;
    gap: 2px;
  }
  .artist-row-name {
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 600;
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artist-row-aliases {
    color: var(--secondary);
    font-size: var(--text-small);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .row-action-btn {
    flex: none;
    min-block-size: 30px;
    padding: 0 10px;
    font-size: 0.78rem;
    white-space: nowrap;
  }
  .artist-editor {
    display: grid;
    gap: 10px;
    padding: 4px 20px 14px;
    background: var(--subtle);
  }
  .artist-editor.is-create {
    padding-block-start: 12px;
    border-block-end: 1px solid var(--line);
  }
  .artist-editor input.is-invalid {
    border-color: var(--danger);
  }
  .field-error {
    color: var(--danger);
    font-size: 0.78rem;
    font-weight: 400;
  }
  .artist-editor-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }
  .artist-empty button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .artist-empty {
    padding: 36px 20px;
    display: grid;
    justify-items: center;
    gap: 10px;
    color: var(--muted);
    font-size: var(--text-small);
  }
  .foot-stat {
    color: var(--muted);
    font-size: 0.78rem;
  }
  @media (max-width: 960px) {
    .artist-toolbar {
      padding-inline: 14px;
    }
    .group-divider,
    .artist-row,
    .artist-editor {
      padding-inline: 14px;
    }
  }
  @media (pointer: coarse) {
    .artist-search input {
      font-size: 1rem;
    }
  }
}
</style>
