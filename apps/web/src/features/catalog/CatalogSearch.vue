<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from "vue";
import SearchField from "@/components/ui/SearchField.vue";
import type { CatalogIndex } from "@/domain/catalog/index.ts";
import {
  parseSearchQuery,
  replaceSearchToken,
} from "@/domain/catalog/query.ts";
import {
  catalogChoices,
  suggestSearch,
  type SearchSuggestion,
} from "@/domain/catalog/suggestions.ts";

const props = defineProps<{ index: CatalogIndex }>();
const model = defineModel<string>({ required: true });
const field = useTemplateRef("field");
const listId = useId();
const focused = ref(false),
  dismissed = ref(false),
  composing = ref(false);
const text = ref(model.value),
  start = ref(0),
  end = ref(0);
const active = ref<string | null>(null);
const choices = computed(() => catalogChoices(props.index));
const tokens = computed(() => parseSearchQuery(text.value));
const token = computed(() =>
  tokens.value.find(
    (item) => item.start <= start.value && end.value <= item.end,
  ),
);
const groups = computed(() =>
  focused.value && !composing.value && token.value
    ? suggestSearch(choices.value, token.value)
    : [],
);
const options = computed(() => groups.value.flatMap((group) => group.items));
const visible = computed(() => !dismissed.value && options.value.length > 0);
const optionId = (syntax: string) =>
  listId + "-" + options.value.findIndex((item) => item.syntax === syntax);
watch(
  groups,
  () => {
    active.value = null;
  },
  { flush: "sync" },
);

function readCaret(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  text.value = input.value;
  start.value = input.selectionStart ?? input.value.length;
  end.value = input.selectionEnd ?? start.value;
}
function reopen(event: Event) {
  dismissed.value = false;
  readCaret(event);
}
function close() {
  dismissed.value = true;
  active.value = null;
}
function choose(item: SearchSuggestion) {
  if (!token.value) return;
  const replacement = replaceSearchToken(text.value, token.value, item.syntax);
  close();
  void field.value?.fill(replacement.value, replacement.caret);
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing || composing.value || event.keyCode === 229) return;
  readCaret(event);
  if (event.key === "Escape") {
    if (visible.value) event.stopPropagation();
    event.preventDefault();
    close();
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Enter") {
    const item = options.value.find((option) => option.syntax === active.value);
    if (visible.value && item) {
      event.preventDefault();
      choose(item);
    } else close(); // SearchField 在同一次回车里提交当前原文。
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
      dismissed.value = false;
    return;
  }
  if (!options.value.length || (event.key === "ArrowUp" && !active.value))
    return;
  event.preventDefault();
  dismissed.value = false;
  const current = options.value.findIndex(
    (item) => item.syntax === active.value,
  );
  const next =
    event.key === "ArrowDown"
      ? Math.min(current + 1, options.value.length - 1)
      : current - 1;
  active.value = options.value[next]?.syntax ?? null;
  if (active.value) {
    const id = optionId(active.value);
    void nextTick(() =>
      document.getElementById(id)?.scrollIntoView({ block: "nearest" }),
    );
  }
}
</script>

<template>
  <SearchField
    ref="field"
    v-model="model"
    label="搜索歌曲或资源"
    input-id="search"
    variant="catalog"
    role="combobox"
    aria-autocomplete="list"
    :aria-expanded="visible"
    :aria-controls="visible ? listId : undefined"
    :aria-activedescendant="visible && active ? optionId(active) : undefined"
    @focus="
      focused = true;
      reopen($event);
    "
    @blur="
      focused = false;
      close();
    "
    @input="reopen"
    @click="reopen"
    @keyup="readCaret"
    @selectionchange="readCaret"
    @compositionstart="composing = true"
    @compositionend="
      composing = false;
      reopen($event);
    "
    @keydown="keydown"
  />
  <div
    v-if="visible"
    :id="listId"
    class="search-suggestions"
    role="listbox"
    aria-label="搜索候选"
    @pointerdown.prevent
  >
    <div
      v-for="group in groups"
      :key="group.field"
      class="suggestion-group"
      role="group"
      :aria-label="group.title"
    >
      <div class="group-title" aria-hidden="true">{{ group.title }}</div>
      <div
        v-for="item in group.items"
        :id="optionId(item.syntax)"
        :key="item.syntax"
        role="option"
        class="suggestion"
        :aria-selected="active === item.syntax"
        @click="choose(item)"
      >
        <span class="suggestion-main">
          <span class="suggestion-label"
            >{{ item.label[0]
            }}<strong v-if="item.label[1]">{{ item.label[1] }}</strong
            >{{ item.label[2] }}</span
          >
          <span v-if="item.detail" class="suggestion-detail">{{
            item.detail
          }}</span>
        </span>
        <span class="suggestion-syntax" aria-hidden="true">{{
          item.syntax
        }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
@layer components {
  .search-suggestions {
    position: absolute;
    inset: calc(100% + 6px) 0 auto;
    z-index: 30;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    max-block-size: min(28rem, 50dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    box-shadow:
      0 14px 36px rgb(16 24 40 / 0.13),
      0 2px 6px rgb(16 24 40 / 0.05);
  }
  .suggestion-group + .suggestion-group {
    padding-block-start: 5px;
    border-block-start: 1px solid var(--line);
  }
  .group-title {
    padding: 3px 10px 4px;
    color: var(--muted);
    font-size: 11.5px;
    font-weight: 500;
  }
  .suggestion {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-block-size: 34px;
    padding: 5px 10px;
    border-radius: 6px;
    color: var(--ink);
    font-size: 13.5px;
    cursor: pointer;
  }
  .suggestion[aria-selected="true"] {
    background: var(--hover);
  }
  .suggestion-main {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-inline-size: 0;
  }
  .suggestion-label,
  .suggestion-detail,
  .suggestion-syntax {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .suggestion-label strong {
    font-weight: 700;
  }
  .suggestion-detail {
    color: var(--muted);
    font-size: 12px;
  }
  .suggestion-syntax {
    flex: none;
    max-inline-size: 48%;
    color: #9aa3b2;
    font:
      12px ui-monospace,
      SFMono-Regular,
      Menlo,
      monospace;
  }
  .suggestion[aria-selected="true"] .suggestion-syntax {
    color: var(--accent);
  }
  @media (hover: hover) {
    .suggestion:hover {
      background: var(--hover);
    }
  }
  @media (max-width: 960px) {
    .suggestion {
      min-block-size: 40px;
      padding: 6px 10px;
    }
    .suggestion-syntax {
      font-size: 11.5px;
    }
  }
  @media (forced-colors: active) {
    .suggestion[aria-selected="true"] {
      outline: 2px solid Highlight;
    }
  }
}
</style>
