<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import EditBanner from "./EditBanner.vue";
import { useEditingStore } from "./editing-store.ts";
import { useEditingUi } from "./editing-ui.ts";

const edit = useEditingStore(),
  account = useAccountStore(),
  ui = useEditingUi(),
  notify = useNotice();
const open = ref(false),
  failure = ref("");
let continuation: (() => void) | undefined;

function guardUnload(event: BeforeUnloadEvent) {
  if (!edit.dirty && !edit.busy) return;
  event.preventDefault();
  event.returnValue = "";
}
onMounted(() => window.addEventListener("beforeunload", guardUnload));
onBeforeUnmount(() => window.removeEventListener("beforeunload", guardUnload));

async function enter() {
  try {
    await edit.begin();
  } catch (error) {
    notify(errorMessage(error), "error");
  }
}

function exit(after: () => void = () => {}) {
  if (edit.busy || open.value) return;
  if (!edit.dirty) {
    edit.discard();
    after();
    return;
  }
  continuation = after;
  failure.value = "";
  open.value = true;
}

function stay() {
  continuation = undefined;
  open.value = false;
}

function finishExit() {
  const after = continuation;
  stay();
  after?.();
}

function discard(navigate = false) {
  const dirty = edit.dirty;
  edit.discard();
  if (dirty) notify("已放弃修改");
  if (navigate) finishExit();
}

function undo() {
  if (edit.undo()) notify("已撤回上一步操作");
}

async function save(navigate = false) {
  failure.value = "";
  try {
    if (!(await edit.save())) return;
    if (navigate) finishExit();
    notify("修改已保存");
  } catch (error) {
    if (navigate)
      failure.value =
        "保存失败，修改仍保留。请重试或继续编辑。" + errorMessage(error);
    else
      notify("保存失败，修改仍保留在编辑模式。" + errorMessage(error), "error");
  }
}

defineExpose({ enter, exit });
</script>

<template>
  <EditBanner
    v-if="edit.active"
    :dirty="edit.dirty"
    :busy="edit.busy"
    :can-undo="edit.canUndo && !edit.inlineDirty"
    :can-curate="account.canCurate"
    @artists="ui.show({ kind: 'artists' })"
    @undo="undo"
    @cancel="discard()"
    @save="save()"
  />
  <AppDialog
    v-if="open"
    v-model="open"
    title="是否保存本次编辑？"
    focus="actions"
    protect
    :pending="edit.busy"
    @dismiss="stay"
  >
    <p>有尚未保存的修改。保存后退出，或放弃本次修改。</p>
    <StatusMessage :text="failure" tone="error" role="alert" />
    <template #actions>
      <button
        type="button"
        class="dialog-leading"
        data-edit-stay
        autofocus
        :disabled="edit.busy"
        @click="stay"
      >
        继续编辑
      </button>
      <button
        type="button"
        data-edit-discard
        :disabled="edit.busy"
        @click="discard(true)"
      >
        不保存
      </button>
      <button
        type="button"
        class="primary-button"
        data-edit-save
        :disabled="edit.busy"
        @click="save(true)"
      >
        保存并退出
      </button>
    </template>
  </AppDialog>
</template>
