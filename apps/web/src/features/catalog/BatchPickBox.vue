<script setup lang="ts">
defineProps<{
  label: string;
  id: string;
  kind: "track" | "video";
  checked: boolean;
  position?: number;
  disabled?: boolean;
}>();
const emit = defineEmits<{ check: [checked: boolean] }>();
</script>

<template>
  <label class="batch-pick">
    <input
      type="checkbox"
      :aria-label="label"
      :data-batch-track="kind === 'track' ? id : undefined"
      :data-batch-video="kind === 'video' ? id : undefined"
      :checked="checked"
      :disabled="disabled"
      :aria-description="position ? '第 ' + position + ' 首点歌' : undefined"
      @change="emit('check', ($event.target as HTMLInputElement).checked)"
    />
    <span aria-hidden="true">{{ position || "" }}</span>
  </label>
</template>

<style scoped>
@layer components {
  .batch-pick {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 3px;
  }
}
</style>
