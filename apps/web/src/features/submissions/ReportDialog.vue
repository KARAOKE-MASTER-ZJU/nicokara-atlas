<script setup lang="ts">
import { ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { reportKinds, reportVideo } from "@/services/api/submissions-client.ts";
import type { ReportKind } from "@/services/api/submissions-client.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useReviewBadge } from "@/features/review/review-badge.ts";
import { useSubmissionStore } from "./submission-store.ts";

const account = useAccountStore(),
  reviewBadge = useReviewBadge(),
  submissions = useSubmissionStore(),
  notify = useNotice();
const resource = submissions.reporting!;
const open = ref(true),
  kind = ref<ReportKind | "">(""),
  note = ref(""),
  busy = ref(false),
  error = ref("");

async function submit() {
  if (!kind.value) return;
  busy.value = true;
  error.value = "";
  try {
    await reportVideo(resource.id, kind.value, note.value);
    if (account.canEdit) void reviewBadge.refresh();
    open.value = false;
    submissions.close();
    notify("已收到报错，管理员会尽快处理");
  } catch (failure) {
    error.value = errorMessage(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AppDialog
    v-model="open"
    title="报错"
    form-action="#report"
    :dirty="Boolean(kind || note)"
    :pending="busy"
    data-report-dialog
    @dismiss="submissions.close"
    @submit="submit"
  >
    <p class="dialog-hint">{{ resource.title }}</p>
    <label class="dialog-field"
      >问题<select v-model="kind" name="kind">
        <option value="">请选择</option>
        <option
          v-for="(label, value) in reportKinds"
          :key="value"
          :value="value"
        >
          {{ label }}
        </option>
      </select></label
    >
    <label class="dialog-field"
      >说明（可选）<textarea
        v-model="note"
        name="note"
        rows="3"
        maxlength="500"
        placeholder="例如：这是翻唱版本，应归入另一首歌曲"
      ></textarea>
    </label>
    <StatusMessage :text="error" tone="error" />
    <template #actions="{ dismiss }">
      <button type="button" @click="dismiss">取消</button>
      <button type="submit" :disabled="busy || !kind">提交报错</button>
    </template>
  </AppDialog>
</template>
