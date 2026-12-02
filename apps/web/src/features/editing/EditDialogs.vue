<script setup lang="ts">
import { useEditingUi } from "./editing-ui.ts";
import TagEditDialog from "./TagEditDialog.vue";
import DeleteTagGroupDialog from "./DeleteTagGroupDialog.vue";
import MoveResourceDialog from "./MoveResourceDialog.vue";
import BatchTagsDialog from "./BatchTagsDialog.vue";

const { prompt } = useEditingUi();
</script>

<template>
  <TagEditDialog v-if="prompt?.kind === 'tag'" :id="prompt.id" />
  <DeleteTagGroupDialog
    v-else-if="prompt?.kind === 'group'"
    :name="prompt.name"
    :scope="prompt.scope"
  />
  <MoveResourceDialog v-else-if="prompt?.kind === 'resource'" :id="prompt.id" />
  <BatchTagsDialog
    v-else-if="prompt?.kind === 'batch-tags'"
    :picks="prompt.picks"
  />
</template>
