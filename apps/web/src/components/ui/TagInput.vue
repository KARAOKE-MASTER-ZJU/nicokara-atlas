<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from "vue";
import AtlasIcon from "@/components/ui/AtlasIcon.vue";
import {
  TAG_MAX_ITEMS,
  TAG_MAX_LENGTH,
  appendTag,
  flattenPastedText,
  moveTag,
} from "@/domain/library/tag-list.ts";

const props = withDefaults(
  defineProps<{
    label: string;
    name?: string;
    sortable?: boolean;
    readonly?: boolean;
    disabled?: boolean;
    needed?: boolean;
    maxItems?: number;
    maxItemLength?: number;
  }>(),
  {
    name: undefined,
    sortable: false,
    readonly: false,
    disabled: false,
    needed: false,
    maxItems: TAG_MAX_ITEMS,
    maxItemLength: TAG_MAX_LENGTH,
  },
);

const emit = defineEmits<{
  escape: [];
}>();

const items = defineModel<string[]>({ required: true });
const draft = defineModel<string>("draft", { default: "" });

const id = useId();
const box = useTemplateRef("box");
const entry = useTemplateRef("entry");

const composing = ref(false);
const liveText = ref("");
const selectedIndex = ref<number | null>(null);
const armedIndex = ref<number | null>(null);
const dupIndex = ref<number | null>(null);
const dragFrom = ref<number | null>(null);
const dropTarget = ref<{ index: number; before: boolean } | null>(null);
let dupTimer: ReturnType<typeof setTimeout> | null = null;

const locked = computed(() => props.readonly || props.disabled);
const canSort = computed(() => props.sortable && !locked.value);
const atLimit = computed(() => items.value.length >= props.maxItems);
const currentText = computed(() =>
  composing.value ? liveText.value : draft.value,
);
const draftLength = computed(() => currentText.value.trim().length);
const tooLong = computed(() => draftLength.value > props.maxItemLength);
const showAddButton = computed(
  () =>
    !locked.value && draftLength.value > 0 && !tooLong.value && !atLimit.value,
);
const showLengthMeter = computed(
  () =>
    !locked.value && draftLength.value >= Math.max(props.maxItemLength - 20, 1),
);
const showCountMeter = computed(
  () => !locked.value && items.value.length >= Math.max(props.maxItems - 10, 1),
);

watch(draft, (value) => {
  if (!composing.value) liveText.value = value;
});

watch(
  () => items.value.length,
  (len) => {
    if (selectedIndex.value !== null && selectedIndex.value >= len)
      selectedIndex.value = null;
    if (armedIndex.value !== null && armedIndex.value >= len)
      armedIndex.value = null;
  },
);

function flashDuplicate(index: number) {
  dupIndex.value = index;
  if (dupTimer) clearTimeout(dupTimer);
  dupTimer = setTimeout(() => {
    if (dupIndex.value === index) dupIndex.value = null;
  }, 760);
}

function clearDraft() {
  draft.value = "";
  liveText.value = "";
  composing.value = false;
  if (entry.value && entry.value.value) entry.value.value = "";
}

/** 提交当前输入框内的文字；超长或达上限时返回 false 并保留原文 */
function commit(): boolean {
  if (locked.value) return true;
  const raw = entry.value ? entry.value.value : draft.value;
  const result = appendTag(items.value, raw, {
    maxItems: props.maxItems,
    maxLength: props.maxItemLength,
  });
  if (result.status === "empty") {
    clearDraft();
    return true;
  }
  if (result.status === "added") {
    items.value = result.items;
    clearDraft();
    armedIndex.value = null;
    selectedIndex.value = null;
    return true;
  }
  if (result.status === "duplicate") {
    clearDraft();
    armedIndex.value = null;
    flashDuplicate(result.index);
    return true;
  }
  return false;
}

function focus() {
  if (locked.value || atLimit.value) return;
  entry.value?.focus({ preventScroll: true });
}

function onBoxClick() {
  selectedIndex.value = null;
  focus();
}

function removeAt(index: number) {
  if (locked.value) return;
  items.value = items.value.filter((_, i) => i !== index);
  selectedIndex.value = null;
  armedIndex.value = null;
  focus();
}

function toggleSelect(index: number) {
  if (!canSort.value) return;
  armedIndex.value = null;
  selectedIndex.value = selectedIndex.value === index ? null : index;
}

function nudge(from: number, to: number) {
  if (!canSort.value) return;
  if (to < 0 || to >= items.value.length) return;
  items.value = moveTag(items.value, from, to);
  selectedIndex.value = to;
}

function onPaste(event: ClipboardEvent) {
  if (locked.value) return;
  const text = event.clipboardData?.getData("text") ?? "";
  if (!text.includes("\n") && !text.includes("\r")) return;
  // 多行粘贴压成单段文字留在输入框，不自动拆成多项
  event.preventDefault();
  const input = entry.value;
  const flattened = flattenPastedText(text);
  if (!input) {
    draft.value += flattened;
    return;
  }
  const start = input.selectionStart ?? draft.value.length;
  const end = input.selectionEnd ?? draft.value.length;
  draft.value =
    draft.value.slice(0, start) + flattened + draft.value.slice(end);
  const caret = start + flattened.length;
  requestAnimationFrame(() => input.setSelectionRange(caret, caret));
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    if (selectedIndex.value !== null || armedIndex.value !== null) {
      selectedIndex.value = null;
      armedIndex.value = null;
      event.stopPropagation();
      return;
    }
    emit("escape");
    return;
  }
  const isIme = composing.value || event.isComposing || event.keyCode === 229;
  if (isIme) return;
  if (event.key === "Enter") {
    if (draft.value.trim()) {
      event.preventDefault();
      commit();
    }
    return;
  }
  if (event.key === "Backspace" && !draft.value && items.value.length) {
    const last = items.value.length - 1;
    if (armedIndex.value === last) {
      items.value = items.value.slice(0, -1);
      armedIndex.value = null;
    } else {
      armedIndex.value = last;
    }
  }
}

function onInput(event: Event) {
  liveText.value = (event.target as HTMLInputElement).value;
  if (armedIndex.value !== null) armedIndex.value = null;
  if (selectedIndex.value !== null) selectedIndex.value = null;
}

function onCompositionEnd(event: Event) {
  composing.value = false;
  liveText.value = (event.target as HTMLInputElement).value;
}

function onBlur(event: FocusEvent) {
  const input = entry.value;
  if (!input || !input.isConnected) return;
  if (
    event.relatedTarget instanceof Node &&
    box.value?.contains(event.relatedTarget)
  )
    return;
  composing.value = false;
  armedIndex.value = null;
  if (input.value.trim()) commit();
}

function onDragStart(event: DragEvent, index: number) {
  if (!canSort.value) return;
  dragFrom.value = index;
  selectedIndex.value = null;
  event.dataTransfer?.setData("text/plain", String(index));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function onDragOver(event: DragEvent, index: number) {
  if (dragFrom.value === null) return;
  event.preventDefault();
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  dropTarget.value = {
    index,
    before: event.clientX < rect.left + rect.width / 2,
  };
}

function onDrop(event: DragEvent, index: number) {
  if (dragFrom.value === null) return;
  event.preventDefault();
  const before =
    dropTarget.value?.index === index ? dropTarget.value.before : true;
  let to = index + (before ? 0 : 1);
  if (dragFrom.value < to) to -= 1;
  items.value = moveTag(items.value, dragFrom.value, to);
  dragFrom.value = null;
  dropTarget.value = null;
}

function onDragEnd() {
  dragFrom.value = null;
  dropTarget.value = null;
}

defineExpose({ commit, focus });
</script>

<template>
  <div
    class="tag-field"
    :class="{ 'field-needed': needed }"
    :data-tag-field="name"
  >
    <span class="tag-field-head">
      <label :for="id">{{ label }}</label>
      <span v-if="showLengthMeter || showCountMeter" class="tag-meters">
        <span
          v-if="showLengthMeter"
          class="tag-meter"
          :class="tooLong ? 'is-danger' : 'is-warn'"
          >{{ draftLength }}/{{ maxItemLength }}</span
        >
        <span
          v-if="showCountMeter"
          class="tag-meter"
          :class="{ 'is-warn': atLimit }"
          >{{ items.length }}/{{ maxItems }}</span
        >
      </span>
      <slot name="head-action" />
    </span>
    <div
      ref="box"
      class="tag-box"
      :class="{
        'is-readonly': readonly,
        'is-disabled': disabled,
        'is-invalid': tooLong,
      }"
      @click="onBoxClick"
    >
      <span
        v-for="(item, index) in items"
        :key="item"
        class="tag-chip"
        :class="{
          'is-sortable': canSort,
          'is-selected': canSort && selectedIndex === index,
          'is-armed': !locked && armedIndex === index,
          'is-dup': dupIndex === index,
          'is-dragging': dragFrom === index,
          'drop-before':
            dropTarget?.index === index &&
            dropTarget.before &&
            dragFrom !== index,
          'drop-after':
            dropTarget?.index === index &&
            !dropTarget.before &&
            dragFrom !== index,
        }"
        :draggable="canSort || undefined"
        :title="item"
        data-tag-chip
        @dragstart="onDragStart($event, index)"
        @dragover="onDragOver($event, index)"
        @drop="onDrop($event, index)"
        @dragend="onDragEnd"
      >
        <button
          v-if="canSort && selectedIndex === index && index > 0"
          type="button"
          class="tag-chip-btn"
          aria-label="前移"
          data-tag-move-left
          @mousedown.prevent
          @pointerdown.prevent
          @click.stop="nudge(index, index - 1)"
        >
          <AtlasIcon name="chevron-left" />
        </button>
        <span
          class="tag-text"
          @mousedown="canSort ? $event.preventDefault() : undefined"
          @pointerdown="canSort ? $event.preventDefault() : undefined"
          @click.stop="toggleSelect(index)"
          >{{ item }}</span
        >
        <button
          v-if="canSort && selectedIndex === index && index < items.length - 1"
          type="button"
          class="tag-chip-btn"
          aria-label="后移"
          data-tag-move-right
          @mousedown.prevent
          @pointerdown.prevent
          @click.stop="nudge(index, index + 1)"
        >
          <AtlasIcon name="chevron-right" />
        </button>
        <button
          v-if="!locked"
          type="button"
          class="tag-chip-btn"
          :aria-label="'移除 ' + item"
          data-tag-remove
          @mousedown.prevent
          @pointerdown.prevent
          @click.stop="removeAt(index)"
        >
          <AtlasIcon name="close" />
        </button>
      </span>

      <span
        v-if="!readonly"
        v-show="!atLimit"
        class="tag-entry-wrap"
        :class="{ 'has-draft': draftLength > 0 }"
      >
        <input
          :id="id"
          ref="entry"
          v-model="draft"
          type="text"
          class="tag-entry"
          :name="name"
          :disabled="disabled"
          enterkeyhint="done"
          autocomplete="off"
          :aria-label="label"
          @compositionstart="composing = true"
          @compositionend="onCompositionEnd"
          @input="onInput"
          @paste="onPaste"
          @keydown="onKeydown"
          @blur="onBlur"
        />
        <button
          v-if="showAddButton"
          type="button"
          class="tag-add-btn"
          data-tag-add
          @mousedown.prevent
          @pointerdown.prevent
          @click.stop="commit()"
        >
          添加
        </button>
      </span>
    </div>
  </div>
</template>

<style scoped>
@layer components {
  .tag-field {
    display: grid;
    gap: 6px;
    min-inline-size: 0;
    align-content: start;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .tag-field-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .tag-field-head label {
    color: var(--ink);
  }
  .tag-meters {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  .tag-meter {
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 400;
    white-space: nowrap;
  }
  .tag-meter.is-warn {
    color: var(--warning);
    font-weight: 500;
  }
  .tag-meter.is-danger {
    color: var(--danger);
    font-weight: 600;
  }
  .tag-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    align-content: flex-start;
    gap: 5px;
    inline-size: 100%;
    min-inline-size: 0;
    min-block-size: 40px;
    max-block-size: 148px;
    overflow-y: auto;
    padding: 6px 8px;
    border: 1px solid var(--field-line);
    border-radius: var(--control-radius);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--text-body);
    font-weight: 400;
    cursor: text;
    transition: border-color 120ms ease;
  }
  .tag-box:focus-within:not(.is-readonly, .is-disabled) {
    border-color: var(--accent);
  }
  .tag-box.is-readonly,
  .tag-box.is-disabled {
    background: var(--subtle);
    color: var(--secondary);
    cursor: default;
  }
  .tag-field.field-needed .tag-box,
  .tag-box.is-invalid {
    border-color: var(--danger);
  }

  /* 单项块：中性浅灰底无外框，避免与输入框盒套盒 */
  .tag-chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    max-inline-size: 100%;
    block-size: 26px;
    padding-inline: 8px 4px;
    border: 0;
    border-radius: 5px;
    background: var(--hover);
    color: var(--ink);
    font-size: var(--text-small);
    line-height: 1;
    user-select: none;
    transition:
      background-color 140ms ease,
      color 140ms ease,
      opacity 120ms ease;
  }
  .tag-box.is-readonly .tag-chip,
  .tag-box.is-disabled .tag-chip {
    padding-inline: 8px;
    background: color-mix(in srgb, var(--line) 65%, transparent);
    color: var(--secondary);
  }
  .tag-chip.is-sortable {
    cursor: grab;
  }
  .tag-chip.is-sortable:active {
    cursor: grabbing;
  }
  .tag-chip.is-dragging {
    opacity: 0.35;
  }
  .tag-chip.drop-before::before,
  .tag-chip.drop-after::after {
    content: "";
    position: absolute;
    inset-block: 1px;
    inline-size: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .tag-chip.drop-before::before {
    inset-inline-start: -4px;
  }
  .tag-chip.drop-after::after {
    inset-inline-end: -4px;
  }
  .tag-chip.is-selected {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tag-chip.is-armed {
    background: color-mix(in srgb, var(--danger) 10%, var(--hover));
    color: var(--danger);
  }
  @keyframes dup-pulse {
    0% {
      background: var(--accent-soft);
      color: var(--accent);
    }
    100% {
      background: var(--hover);
      color: var(--ink);
    }
  }
  .tag-chip.is-dup {
    animation: dup-pulse 750ms ease-out;
  }

  .tag-text {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-block: 2px;
  }
  .tag-chip-btn {
    flex: none;
    display: inline-grid;
    place-items: center;
    inline-size: 18px;
    block-size: 18px;
    min-block-size: 0;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
  }
  .tag-chip-btn:hover {
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    color: var(--ink);
  }
  .tag-chip.is-selected .tag-chip-btn {
    color: var(--accent);
  }
  .tag-chip.is-selected .tag-chip-btn:hover {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .tag-chip-btn :deep(svg) {
    inline-size: 12px;
    block-size: 12px;
  }

  .tag-entry-wrap {
    display: flex;
    flex: 1 1 20px;
    align-items: center;
    gap: 4px;
    min-inline-size: 20px;
    max-inline-size: 100%;
  }
  .tag-entry-wrap.has-draft {
    flex: 1 1 180px;
    min-inline-size: min(100%, 180px);
  }
  .tag-entry {
    display: block;
    flex: 1 1 20px;
    inline-size: 100%;
    min-inline-size: 20px;
    min-block-size: 26px;
    padding: 1px 4px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--ink);
    font-size: var(--text-body);
    line-height: 1.4;
  }
  .tag-entry:focus-visible {
    outline: none;
    border-color: transparent;
  }
  .tag-add-btn {
    flex: none;
    min-block-size: 24px;
    padding: 0 6px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--accent);
    font-size: 0.76rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .tag-add-btn:hover {
    background: var(--hover);
    color: var(--accent-hover);
  }

  @media (pointer: coarse) {
    .tag-entry {
      font-size: 16px;
    }
  }
}
</style>
