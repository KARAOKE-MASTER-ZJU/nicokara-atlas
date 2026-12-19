<script setup lang="ts">
import { useAccountStore } from "@/features/account/account-store.ts";
import { useEditingUi } from "./editing-ui.ts";
import ArtistAliasesDialog from "./ArtistAliasesDialog.vue";
import CategoryEditDialog from "./CategoryEditDialog.vue";
import MoveResourceDialog from "./MoveResourceDialog.vue";
import BatchCategoriesDialog from "./BatchCategoriesDialog.vue";

const account = useAccountStore();
const { prompt } = useEditingUi();
</script>

<template>
  <CategoryEditDialog v-if="prompt?.kind === 'category'" :id="prompt.id" />
  <MoveResourceDialog v-else-if="prompt?.kind === 'resource'" :id="prompt.id" />
  <BatchCategoriesDialog
    v-else-if="prompt?.kind === 'batch-categories'"
    :picks="prompt.picks"
  />
  <ArtistAliasesDialog
    v-else-if="prompt?.kind === 'artists' && account.canCurate"
    :pinned-names="prompt.pinnedNames"
  />
</template>
