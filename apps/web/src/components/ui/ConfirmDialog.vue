<script setup lang="ts">
import AppDialog from "./AppDialog.vue";

defineProps<{
  title: string;
  message: string;
  cancelText?: string;
  confirmText?: string;
  pending?: boolean;
}>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ decision: [confirmed: boolean] }>();
</script>

<template>
  <AppDialog
    v-model="open"
    :title="title"
    focus="actions"
    protect
    :pending="pending"
    @dismiss="emit('decision', false)"
  >
    <p role="alert">{{ message }}</p>
    <template #actions="{ dismiss }">
      <button
        type="button"
        data-confirm-cancel
        autofocus
        :disabled="pending"
        @click="dismiss"
      >
        {{ cancelText ?? "取消" }}
      </button>
      <button
        type="button"
        class="primary-button"
        data-confirm-accept
        :disabled="pending"
        @click="emit('decision', true)"
      >
        {{ confirmText ?? "确认" }}
      </button>
    </template>
  </AppDialog>
</template>
