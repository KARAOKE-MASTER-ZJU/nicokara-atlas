<script setup lang="ts">
import type { Notice } from "@/composables/notice.ts";
import AtlasIcon from "./AtlasIcon.vue";

defineProps<{ notice: Notice | null }>();
const emit = defineEmits<{ pause: []; resume: [] }>();
</script>

<template>
  <Transition name="toast">
    <div
      v-if="notice"
      class="action-toast"
      :class="{ 'is-error': notice.tone === 'error' }"
      :role="notice.tone === 'error' ? 'alert' : 'status'"
      @pointerenter="emit('pause')"
      @pointerleave="emit('resume')"
    >
      <AtlasIcon
        class="toast-icon"
        :name="notice.tone === 'error' ? 'alert' : 'check-circle'"
      />
      <span>{{ notice.text }}</span>
    </div>
  </Transition>
</template>

<style scoped>
@layer components {
  .action-toast {
    position: fixed;
    z-index: 40;
    inset: auto auto max(24px, env(safe-area-inset-bottom)) 50%;
    display: flex;
    align-items: center;
    gap: 9px;
    inline-size: max-content;
    max-inline-size: min(440px, calc(100% - 32px));
    border: 1px solid rgb(20 23 31 / 0.08);
    border-radius: 22px;
    padding: 9px 16px 9px 13px;
    color: var(--ink);
    background: rgb(255 255 255 / 0.94);
    box-shadow:
      0 10px 28px rgb(20 23 31 / 0.11),
      0 2px 6px rgb(20 23 31 / 0.05);
    backdrop-filter: blur(12px);
    font-size: var(--text-small);
    font-weight: 500;
    line-height: 1.45;
    overflow-wrap: anywhere;
    transform: translateX(-50%);
  }
  .toast-icon {
    flex: none;
    inline-size: 15px;
    block-size: 15px;
    color: var(--accent);
  }
  .is-error .toast-icon {
    color: var(--danger);
  }
  .toast-enter-active {
    transition:
      opacity 180ms var(--ease-out),
      transform 180ms var(--ease-out);
  }
  .toast-leave-active {
    transition:
      opacity 140ms ease-in,
      transform 140ms ease-in;
  }
  .toast-enter-from,
  .toast-leave-to {
    opacity: 0;
    transform: translate(-50%, 8px) scale(0.97);
  }
  @media (prefers-reduced-motion: reduce) {
    .toast-enter-from,
    .toast-leave-to {
      transform: translateX(-50%);
    }
  }
  @media (forced-colors: active) {
    .action-toast {
      border-color: CanvasText;
      background: Canvas;
    }
  }
}
</style>
