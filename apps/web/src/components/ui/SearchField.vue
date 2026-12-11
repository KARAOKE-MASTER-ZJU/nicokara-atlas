<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";

defineOptions({ inheritAttrs: false });

defineProps<{
  label: string;
  inputId?: string;
  variant?: "catalog" | "filter";
}>();
const model = defineModel<string>({ required: true });
const draft = ref(model.value);
const input = useTemplateRef("input");
let timer: ReturnType<typeof setTimeout> | undefined;

function commit() {
  clearTimeout(timer);
  model.value = draft.value;
}

function onEnter(event: KeyboardEvent) {
  if (!event.defaultPrevented && !event.isComposing && event.keyCode !== 229)
    commit();
}

async function fill(value: string, caret: number) {
  draft.value = value;
  commit();
  await nextTick();
  input.value?.focus({ preventScroll: true });
  input.value?.setSelectionRange(caret, caret);
}
defineExpose({ fill });

watch(draft, () => {
  clearTimeout(timer);
  timer = setTimeout(commit, 200);
});
watch(model, (value) => {
  if (draft.value !== value) draft.value = value;
});
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <label class="search-box" :class="variant">
    <input
      ref="input"
      v-bind="$attrs"
      :id="inputId"
      v-model="draft"
      type="search"
      autocomplete="off"
      :placeholder="label"
      :aria-label="label"
      @keydown.enter="onEnter"
    />
  </label>
</template>

<style scoped>
@layer components {
  .search-box {
    position: relative;
    display: block;
    min-inline-size: 0;
  }
  .search-box::before {
    content: "";
    position: absolute;
    inset-inline-start: 12px;
    inset-block-start: calc(50% - 7.5px);
    inline-size: 15px;
    block-size: 15px;
    background-color: var(--muted);
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='11' cy='11' r='8'/%3E%3Cpath d='m21 21-4.3-4.3'/%3E%3C/svg%3E")
      center / contain no-repeat;
    pointer-events: none;
  }
  .search-box > input {
    padding-inline-start: 36px;
    background: var(--subtle);
    border-color: var(--field-line);
  }
  .search-box > input::placeholder {
    color: revert;
    opacity: revert;
    font-size: var(--text-body);
  }
  .search-box > input:focus {
    background: var(--surface);
    border-color: var(--accent);
  }
  .search-box.catalog > input {
    padding-inline-start: 38px;
  }
  .search-box.filter::before {
    inset-inline-start: 10px;
  }
  .search-box.filter > input {
    min-block-size: 36px;
    padding-inline-start: 32px;
    border-color: var(--line);
    font-size: var(--text-small);
  }
  .search-box.filter > input::placeholder {
    font-size: var(--text-small);
  }
  .search-box.filter > input:focus {
    border-color: var(--accent);
  }

  @media (pointer: coarse) {
    .search-box.filter > input {
      font-size: 1rem;
    }
  }
  @media (forced-colors: active) {
    .search-box::before {
      forced-color-adjust: none;
      background-color: CanvasText;
    }
  }
}
</style>
