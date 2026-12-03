<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { entryTagSuggestions } from "@/domain/entry/record-songs.ts";
import type { RecordingResult } from "@/domain/entry/record-songs.ts";
import type { SongEntry } from "@/domain/entry/song-csv.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useCatalogStore } from "@/features/catalog/catalog-store.ts";
import { restoreEntryDraft, storeEntryDraft } from "./entry-draft.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import TaskField from "@/features/tasks/TaskField.vue";
import EntryActionRow from "./EntryActionRow.vue";

const props = defineProps<{
  active: boolean;
  save: (entries: readonly SongEntry[]) => Promise<RecordingResult>;
}>();
const emit = defineEmits<{ saved: [result: RecordingResult] }>();
const catalog = useCatalogStore();
const empty = () => ({ title: "", performer: "", project: "", group: "" });
const account = useAccountStore();
const owner = account.profile?.username;
const draft = reactive(restoreEntryDraft(owner) ?? empty());
watch(draft, (value) => storeEntryDraft(owner, value), { flush: "post" });
onBeforeUnmount(() => storeEntryDraft(owner, null));
const saving = ref(false),
  status = ref(""),
  invalidTitle = ref(false);
const title = useTemplateRef("title");
const projects = computed(() => entryTagSuggestions(catalog.saved, "企划"));
const groups = computed(() => entryTagSuggestions(catalog.saved, "系列与组合"));
let visit = 0;
function clear() {
  Object.assign(draft, empty());
  invalidTitle.value = false;
  status.value = "";
}
watch(
  () => props.active,
  (active) => {
    if (!active) {
      visit++;
      clear();
    }
  },
);

function invalid() {
  invalidTitle.value = true;
  status.value = "请填写歌名";
}
function clearIssue() {
  if (invalidTitle.value) {
    invalidTitle.value = false;
    status.value = "";
  }
}

async function submit() {
  if (saving.value) return;
  if (!draft.title.trim()) {
    invalid();
    title.value?.focus();
    return;
  }
  saving.value = true;
  status.value = "";
  const current = visit;
  try {
    const result = await props.save([{ ...draft }]);
    if (current !== visit) return;
    clear();
    emit("saved", result);
  } catch (error) {
    if (current === visit) status.value = errorMessage(error);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form
    method="post"
    data-admin-single
    aria-labelledby="song-entry-title"
    @submit.prevent="submit"
  >
    <div class="single-import-fields">
      <TaskField for-id="aTitle" label="歌名">
        <input
          id="aTitle"
          ref="title"
          v-model="draft.title"
          name="title"
          required
          :disabled="saving"
          autocomplete="off"
          placeholder="输入歌名"
          :aria-invalid="invalidTitle"
          :aria-describedby="invalidTitle ? 'songEntryStatus' : undefined"
          @invalid="invalid"
          @input="clearIssue"
        />
      </TaskField>
      <TaskField for-id="aPerformer" label="歌手 / 乐队" optional>
        <input
          id="aPerformer"
          v-model="draft.performer"
          name="performer"
          :disabled="saving"
          autocomplete="off"
          placeholder="多位用顿号分隔"
        />
      </TaskField>
      <TaskField for-id="aProject" label="企划" optional>
        <input
          id="aProject"
          v-model="draft.project"
          name="project"
          list="aProjectOptions"
          :disabled="saving"
          autocomplete="off"
          aria-describedby="songEntryTagsHelp"
          placeholder="选择或输入标签"
        />
        <datalist id="aProjectOptions">
          <option v-for="label in projects" :key="label" :value="label" />
        </datalist>
      </TaskField>
      <TaskField for-id="aGroup" label="组合 / 系列" optional>
        <input
          id="aGroup"
          v-model="draft.group"
          name="group"
          list="aGroupOptions"
          :disabled="saving"
          autocomplete="off"
          aria-describedby="songEntryTagsHelp"
          placeholder="选择或输入标签"
        />
        <datalist id="aGroupOptions">
          <option v-for="label in groups" :key="label" :value="label" />
        </datalist>
      </TaskField>
    </div>
    <EntryActionRow>
      <small id="songEntryTagsHelp">多个标签用顿号分隔。</small>
      <small id="songEntryStatus" role="status">{{ status }}</small>
      <button type="submit" class="primary-button" :disabled="saving">
        {{ saving ? "正在添加…" : "添加歌曲" }}
      </button>
    </EntryActionRow>
  </form>
</template>

<style scoped>
@layer components {
  .single-import-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 20px;
  }
  @media (max-width: 960px) {
    .single-import-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
