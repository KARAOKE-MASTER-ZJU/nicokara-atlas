<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  useId,
  useTemplateRef,
  watch,
} from "vue";
import AtlasIcon from "./AtlasIcon.vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  title: string;
  wide?: boolean;
  formAction?: string;
  dirty?: boolean;
  pending?: boolean;
  protect?: boolean;
  focus?: "body" | "actions";
}>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ submit: [event: SubmitEvent]; dismiss: [] }>();
const dialog = useTemplateRef("dialog");
const heading = useId();
const mayLightDismiss = computed(
  () => !props.dirty && !props.pending && !props.protect,
);
let pressedOutside = false;

function sync() {
  const element = dialog.value;
  if (!element || element.open === open.value) return;
  if (open.value) {
    pressedOutside = false;
    element.showModal();
  } else element.close();
}
onMounted(sync);
onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close();
});
watch(open, sync, { flush: "post" });

function dismiss() {
  if (!open.value || props.pending) return;
  open.value = false;
  emit("dismiss");
}

function closed() {
  if (!dialog.value?.open) dismiss();
}

function outside(event: PointerEvent | MouseEvent) {
  const element = dialog.value;
  if (!element || event.target !== element) return false;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  );
}

function startPointer(event: PointerEvent) {
  pressedOutside =
    mayLightDismiss.value &&
    !("closedBy" in HTMLDialogElement.prototype) &&
    outside(event);
}

function finishPointer(event: MouseEvent) {
  if (pressedOutside && mayLightDismiss.value && outside(event)) dismiss();
  pressedOutside = false;
}

function onSubmit(event: SubmitEvent) {
  event.preventDefault();
  if (!props.pending) emit("submit", event);
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      v-bind="$attrs"
      class="app-dialog"
      :class="{ 'app-dialog-wide': wide }"
      :aria-labelledby="heading"
      :closedby="mayLightDismiss ? 'any' : 'none'"
      :aria-busy="pending || undefined"
      @cancel="!mayLightDismiss && $event.preventDefault()"
      @close="closed"
      @pointerdown="startPointer"
      @click="finishPointer"
    >
      <div class="dialog-panel">
        <header class="dialog-head">
          <h1 :id="heading">{{ title }}</h1>
          <button
            type="button"
            class="icon-button"
            aria-label="关闭弹窗"
            data-auth-close
            :autofocus="focus === undefined"
            :disabled="pending"
            @click="dismiss"
          >
            <AtlasIcon name="close" />
          </button>
        </header>
        <component
          :is="formAction ? 'form' : 'div'"
          class="dialog-content"
          :method="formAction ? 'post' : undefined"
          :action="formAction"
          :aria-labelledby="formAction ? heading : undefined"
          @submit="onSubmit"
        >
          <div class="dialog-body"><slot :dismiss="dismiss" /></div>
          <footer v-if="$slots.actions" class="dialog-foot">
            <slot name="actions" :dismiss="dismiss" />
          </footer>
        </component>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
@layer components {
  .app-dialog {
    --dialog-size: min(640px, 84dvh);
    box-sizing: border-box;
    inline-size: min(var(--dialog-width, 500px), calc(100% - 28px));
    max-inline-size: none;
    max-block-size: var(--dialog-size);
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--dialog-radius);
    padding: 0;
    color: var(--ink);
    background: var(--surface);
    box-shadow: var(--dialog-shadow);
  }
  .app-dialog-wide {
    --dialog-width: 670px;
  }
  .app-dialog:modal,
  .app-dialog::backdrop {
    overscroll-behavior: contain;
  }
  .app-dialog::backdrop {
    overflow: hidden;
    background: color-mix(
      in srgb,
      var(--backdrop) var(--dialog-backdrop-opacity),
      transparent
    );
    backdrop-filter: blur(var(--dialog-backdrop-blur));
  }
  .dialog-panel,
  .dialog-content {
    display: flex;
    flex-direction: column;
    min-block-size: 0;
  }
  .dialog-panel {
    max-block-size: calc(var(--dialog-size) - 2px);
  }
  .dialog-head,
  .dialog-foot {
    display: flex;
    align-items: center;
    flex: none;
    gap: 10px;
  }
  .dialog-head {
    justify-content: space-between;
    padding: 18px 20px 14px;
    border-block-end: 1px solid var(--line);
  }
  .dialog-head h1 {
    min-inline-size: 0;
    margin: 0;
    font-size: 1rem;
    line-height: 1.35;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .dialog-head button {
    flex: none;
  }
  .dialog-body {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 18px 20px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .dialog-foot {
    justify-content: end;
    flex-wrap: wrap;
    padding: 14px 20px;
    border-block-start: 1px solid var(--line);
    background: var(--subtle);
  }
}
</style>
