<script setup lang="ts">
const props = defineProps<{
  id: string;
  title: string;
  number: string;
  rank: number;
  length: number;
  disabled: boolean;
  invalid: boolean;
}>();
const emit = defineEmits<{
  number: [value: string];
  move: [rank: number];
  drag: [event: PointerEvent];
}>();

function keyMove(event: KeyboardEvent) {
  const target = {
    ArrowUp: props.rank - 1,
    ArrowDown: props.rank + 1,
    Home: 0,
    End: props.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  emit("move", target);
}
</script>

<template>
  <div class="favorite-order-controls">
    <button
      type="button"
      class="favorite-order-handle"
      :data-favorite-drag="id"
      :disabled="disabled"
      :aria-label="'拖动调整 ' + title + ' 的顺序'"
      title="拖动排序，也可使用上下方向键"
      @keydown="keyMove"
      @pointerdown="emit('drag', $event)"
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M5 6h14M5 12h14M5 18h14" />
      </svg>
    </button>
    <input
      type="text"
      inputmode="numeric"
      autocomplete="off"
      class="favorite-order-number"
      :data-favorite-order-number="id"
      :aria-label="title + ' 的排序编号'"
      :disabled="disabled"
      :value="number"
      :aria-invalid="invalid && Boolean(number)"
      @input="emit('number', ($event.target as HTMLInputElement).value)"
    />
    <span class="favorite-order-steps">
      <button
        type="button"
        class="icon-button"
        :aria-label="'上移 ' + title"
        data-favorite-step="-1"
        :disabled="disabled || rank <= 0"
        @click="emit('move', rank - 1)"
      >
        ↑
      </button>
      <button
        type="button"
        class="icon-button"
        :aria-label="'下移 ' + title"
        data-favorite-step="1"
        :disabled="disabled || rank >= length - 1"
        @click="emit('move', rank + 1)"
      >
        ↓
      </button>
    </span>
  </div>
</template>

<style scoped>
@layer components {
  .favorite-order-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-inline-start: 20px;
  }
  .favorite-order-handle {
    border-color: transparent;
    padding-inline: 5px;
    touch-action: none;
    cursor: grab;
    -webkit-user-select: none;
    user-select: none;
  }
  .favorite-order-handle:active {
    cursor: grabbing;
  }
  input.favorite-order-number {
    inline-size: 44px;
    min-block-size: 30px;
    padding: 3px;
    text-align: center;
    font-weight: 600;
  }
  .favorite-order-steps {
    display: flex;
    gap: 2px;
  }
  .favorite-order-steps button {
    inline-size: 26px;
    min-block-size: 28px;
    padding: 0;
    border-radius: 5px;
  }
  @media (max-width: 960px) {
    .favorite-order-controls {
      padding-inline-start: 8px;
      gap: 2px;
    }
  }
  @media (max-width: 395px) {
    .favorite-order-steps {
      display: grid;
    }
  }
}
</style>
