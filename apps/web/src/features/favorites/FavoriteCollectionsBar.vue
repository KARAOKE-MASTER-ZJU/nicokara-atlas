<script setup lang="ts">
import type { FavoriteCollection } from "../../services/api/favorites-client.ts";

defineProps<{
  collections: readonly FavoriteCollection[];
  active: string;
  sorting: boolean;
  sortDisabled: boolean;
  saveDisabled: boolean;
  busy: boolean;
  queueDisabled: boolean;
  issue?: string;
}>();
const emit = defineEmits<{
  choose: [id: string];
  create: [];
  startOrder: [];
  cancelOrder: [];
  saveOrder: [];
  queue: [];
}>();

function choose(event: MouseEvent, id: string) {
  emit("choose", id);
  if (!(event.currentTarget instanceof HTMLButtonElement)) return;
  event.currentTarget.focus({ preventScroll: true });
  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function navigate(event: KeyboardEvent) {
  if (
    !(event.currentTarget instanceof HTMLElement) ||
    !(event.target instanceof HTMLButtonElement)
  )
    return;
  const tabs = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    ),
  ];
  const index = tabs.indexOf(event.target);
  const next = {
    ArrowRight: tabs[(index + 1) % tabs.length],
    ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
    Home: tabs[0],
    End: tabs.at(-1),
  }[event.key];
  if (next) {
    event.preventDefault();
    next.click();
  }
}
</script>

<template>
  <section class="favorite-collections" aria-label="收藏合集">
    <div class="favorite-collection-heading">
      <div
        class="favorite-collection-tabs"
        role="tablist"
        aria-label="收藏合集"
        @keydown="navigate"
      >
        <button
          v-for="collection in collections"
          :key="collection.id"
          type="button"
          role="tab"
          :data-favorite-collection="collection.id"
          aria-controls="favorite-catalog-panel"
          :aria-selected="collection.id === active"
          :tabindex="collection.id === active ? 0 : -1"
          :disabled="sorting && collection.id !== active"
          @click="choose($event, collection.id)"
        >
          {{ collection.name }} <small>{{ collection.itemIds.length }}</small>
        </button>
      </div>
      <div class="favorite-collection-actions">
        <button
          type="button"
          data-create-favorite-collection
          :disabled="sorting"
          @click="emit('create')"
        >
          ＋ 新建合集
        </button>
        <button
          type="button"
          data-favorite-order-toggle
          :aria-pressed="sorting"
          :disabled="sorting ? saveDisabled : sortDisabled"
          @click="sorting ? emit('saveOrder') : emit('startOrder')"
        >
          {{ sorting ? "保存顺序" : "调整顺序" }}
        </button>
        <button
          v-if="sorting"
          type="button"
          data-favorite-order-cancel
          :disabled="busy"
          @click="emit('cancelOrder')"
        >
          取消
        </button>
        <button
          type="button"
          class="primary-button"
          data-queue-collection
          :disabled="queueDisabled || sorting"
          @click="emit('queue')"
        >
          全部点歌
        </button>
      </div>
    </div>
    <span v-if="issue" class="favorite-order-error" role="alert">{{
      issue
    }}</span>
  </section>
</template>

<style scoped>
@layer components {
  .favorite-collections {
    padding: 16px 20px;
    border-block-end: 1px solid var(--line);
    border-radius: var(--radius) var(--radius) 0 0;
    background: var(--subtle);
  }
  .favorite-collection-heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    min-inline-size: 0;
  }
  .favorite-collection-tabs {
    display: flex;
    overflow: auto;
    scrollbar-width: thin;
    min-inline-size: 0;
    flex: 1;
    gap: 6px;
  }
  .favorite-collection-tabs > button {
    flex: none;
    position: relative;
    white-space: nowrap;
    padding-inline: 12px;
    border: 1px solid transparent;
    border-radius: var(--control-radius);
    background: transparent;
  }
  .favorite-collection-tabs > button:focus-visible {
    outline-offset: -3px;
  }
  .favorite-collection-tabs > button[aria-selected="true"] {
    border-color: var(--field-line);
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(16 24 40 / 0.05);
    color: var(--accent);
    font-weight: 600;
  }
  .favorite-collection-tabs small {
    color: var(--muted);
  }
  .favorite-collection-tabs [aria-selected="true"] small {
    color: var(--accent);
  }
  .favorite-collection-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .favorite-order-error {
    display: block;
    padding: 4px;
    color: var(--danger);
  }
  @media (max-width: 960px) {
    .favorite-collections {
      padding: 12px 14px;
    }
    .favorite-collection-heading {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
