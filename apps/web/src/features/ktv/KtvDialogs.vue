<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { ktvOrigin } from "@/domain/ktv/requests.ts";
import { errorMessage } from "@/services/api/http.ts";
import { restoreKtvName } from "@/services/storage/ktv-cache.ts";
import { useAccountStore } from "@/features/account/account-store.ts";
import { useKtvStore } from "./ktv-store.ts";

const account = useAccountStore(),
  ktv = useKtvStore();
const roomOpen = ref(false),
  confirmOpen = ref(false),
  busy = ref(false);
const roomId = ref(""),
  username = ref(""),
  errorText = ref(""),
  checkMessage = ref("");
const initial = ref({ id: "", name: "" });
const dirty = computed(
  () =>
    roomId.value !== initial.value.id || username.value !== initial.value.name,
);
// 房间号和用户名都要填，没填时「连接」不可点
const roomBlank = computed(
  () => !roomId.value.trim() || !username.value.trim(),
);
const followUp = ref<(() => void) | null>(null);
// 点歌时发现房间太久没有动静：说明原因，等用户确认或换一个房间
const idleReason = ref("");
let abandon: (() => void) | undefined;
let decide: ((choice: boolean) => void) | undefined;

function showRoom(after?: () => void) {
  errorText.value = "";
  roomId.value = ktv.room?.roomId ?? "";
  username.value =
    ktv.room?.username || restoreKtvName() || account.profile?.username || "";
  initial.value = { id: roomId.value, name: username.value };
  followUp.value = after ?? null;
  idleReason.value = "";
  roomOpen.value = true;
}

function askForRoom(reason: string) {
  // 用户已经自己打开了窗口时，保留填到一半的内容
  if (!roomOpen.value) showRoom();
  idleReason.value = reason;
  return new Promise<boolean>((resolve) => {
    followUp.value = () => resolve(true);
    abandon = () => resolve(false);
  });
}

function leaveRoom() {
  followUp.value = null;
  abandon?.();
  abandon = undefined;
}

function selectOldRoom(event: FocusEvent) {
  if (idleReason.value && roomId.value === initial.value.id)
    (event.target as HTMLInputElement).select();
}

async function connectRoom() {
  if (busy.value || roomBlank.value) return;
  busy.value = true;
  errorText.value = "";
  try {
    await ktv.connect(roomId.value, username.value);
    const after = followUp.value;
    followUp.value = null;
    abandon = undefined;
    roomOpen.value = false;
    after?.();
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}

function disconnectRoom() {
  ktv.disconnect();
  leaveRoom();
  roomOpen.value = false;
}

function askToSkip(code?: string) {
  const explanation =
    code === "KTV_RESOURCE_INVALID"
      ? "本次检查提示资源已失效或不可播放。"
      : "暂时无法确认资源有效性。";
  checkMessage.value =
    explanation +
    "确认后将继续本次点歌，并在断开或重新连接前跳过所有点歌资源的有效性检查。资源可能无法播放。";
  return new Promise<boolean>((resolve) => {
    decide = resolve;
    confirmOpen.value = true;
  });
}

function finish(value: boolean) {
  confirmOpen.value = false;
  decide?.(value);
  decide = undefined;
}
onBeforeUnmount(() => {
  finish(false);
  leaveRoom();
});

defineExpose({ showRoom, askForRoom, askToSkip });
</script>

<template>
  <AppDialog
    v-if="roomOpen"
    v-model="roomOpen"
    title="连接 KTV 房间"
    form-action="/api/ktv/room"
    focus="body"
    :dirty="dirty"
    :pending="busy"
    @submit="connectRoom"
    @dismiss="leaveRoom"
  >
    <p v-if="idleReason" class="dialog-hint" data-ktv-idle>{{ idleReason }}</p>
    <FormField
      v-model="roomId"
      label="房间号或链接"
      name="ktvRoom"
      autocomplete="off"
      spellcheck="false"
      autofocus
      @focus="selectOldRoom"
    />
    <FormField
      v-model="username"
      label="点歌显示用户名"
      name="ktvUsername"
      autocomplete="nickname"
      maxlength="20"
    />
    <a
      class="ktv-room-link"
      :href="
        ktv.room
          ? ktvOrigin + '/room?roomId=' + encodeURIComponent(ktv.room.roomId)
          : ktvOrigin + '/'
      "
      target="_blank"
      rel="noopener noreferrer"
      >{{ ktv.room ? "打开当前房间 ↗" : "前往 KTV 创建房间 ↗" }}</a
    >
    <StatusMessage
      :text="errorText || (busy ? '正在检查房间…' : '')"
      tone="error"
    />
    <template #actions>
      <button
        v-if="ktv.room"
        type="button"
        class="dialog-danger-action dialog-leading"
        data-ktv-disconnect
        :disabled="busy"
        @click="disconnectRoom"
      >
        断开连接
      </button>
      <button type="submit" :disabled="busy || roomBlank">
        {{ followUp ? "连接并点歌" : "保存并连接" }}
      </button>
    </template>
  </AppDialog>
  <ConfirmDialog
    v-if="confirmOpen"
    v-model="confirmOpen"
    title="跳过本次连接的资源检查？"
    :message="checkMessage"
    cancel-text="取消，保留检查"
    confirm-text="确认跳过并继续点歌"
    @decision="finish"
  />
</template>

<style scoped>
@layer components {
  .ktv-room-link {
    display: flex;
    align-items: center;
    justify-content: center;
    min-block-size: 38px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    color: var(--secondary);
    font-size: var(--text-small);
    font-weight: 500;
    text-decoration: none;
  }
  .ktv-room-link:hover {
    border-color: var(--field-line);
    background: var(--subtle);
    color: var(--ink);
  }
  button[type="submit"] {
    min-block-size: 36px;
    padding-inline: 16px;
    font-size: var(--text-body);
    white-space: nowrap;
  }
}
</style>
