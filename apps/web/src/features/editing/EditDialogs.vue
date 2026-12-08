<script setup lang="ts">
import { useEditingUi } from "./editing-ui.ts";
import CategoryEditDialog from "./CategoryEditDialog.vue";
import MoveResourceDialog from "./MoveResourceDialog.vue";
import BatchCategoriesDialog from "./BatchCategoriesDialog.vue";

const { prompt } = useEditingUi();
</script>

<template>
  <CategoryEditDialog v-if="prompt?.kind === 'category'" :id="prompt.id" />
  <MoveResourceDialog v-else-if="prompt?.kind === 'resource'" :id="prompt.id" />
  <BatchCategoriesDialog
    v-else-if="prompt?.kind === 'batch-categories'"
    :picks="prompt.picks"
  />
</template>
