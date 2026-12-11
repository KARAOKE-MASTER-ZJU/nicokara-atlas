<script setup lang="ts">
import { useId } from "vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  label: string;
  name: string;
  hint?: string;
  error?: string;
  inputId?: string;
}>();
const value = defineModel<string>({ required: true });
const generatedId = useId();
const id = props.inputId ?? generatedId;
</script>

<template>
  <label class="form-field" :for="id">
    {{ label }}
    <input
      :id="id"
      v-model="value"
      v-bind="$attrs"
      :name="name"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error || hint ? id + '-message' : undefined"
    />
    <small
      v-if="error || hint"
      :id="id + '-message'"
      :class="{ 'field-error': error }"
      >{{ error || hint }}</small
    >
  </label>
</template>

<style scoped>
@layer components {
  .form-field {
    display: grid;
    gap: 6px;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .form-field input {
    padding-inline: 12px;
    font-size: var(--text-body);
    font-weight: 400;
  }
  .form-field small {
    font-weight: 400;
    color: var(--muted);
  }
  .form-field .field-error {
    color: var(--danger);
  }
  @media (pointer: coarse) {
    .form-field input {
      font-size: 1rem;
    }
  }
}
</style>
