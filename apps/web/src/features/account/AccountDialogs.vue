<script setup lang="ts">
import { computed, ref, useTemplateRef } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import { useAccountStore } from "./account-store.ts";
import BilibiliBindDialog from "./BilibiliBindDialog.vue";
import type { BindDialogOptions } from "./BilibiliBindDialog.vue";

type Mode = "login" | "register" | "account" | "password";
const props = defineProps<{ skin: "pink" | "blue" }>();
const emit = defineEmits<{
  setSkin: [value: "pink" | "blue"];
  signedOut: [];
}>();
const account = useAccountStore();
const favorites = useFavoritesStore();
const notify = useNotice();
const bindDialog = useTemplateRef("bindDialog");
const mode = ref<Mode | null>(null);
const open = computed({
  get: () => mode.value !== null,
  set: (value) => {
    if (!value) mode.value = null;
  },
});
const username = ref(""),
  password = ref(""),
  repeat = ref(""),
  oldPassword = ref("");
const busy = ref(false),
  errorText = ref("");
const unbindConfirmOpen = ref(false);
const unbindBusy = ref(false);
const form = computed(() =>
  mode.value && mode.value !== "account"
    ? "/api/users/" + mode.value
    : undefined,
);
const dirty = computed(
  () =>
    !!(username.value || password.value || repeat.value || oldPassword.value),
);
// 必填项没填、用户名不足 2 个字时提交按钮不可点（密码不去空白，空格也算字符）
const blank = computed(() => {
  if (mode.value === "password")
    return !oldPassword.value || !password.value || !repeat.value;
  return (
    username.value.trim().length < 2 ||
    !password.value ||
    (mode.value === "register" && !repeat.value)
  );
});
const title = computed(
  () =>
    ({
      login: "用户登录",
      register: "注册账号",
      password: "修改密码",
      account: account.profile?.username ?? "账户",
    })[mode.value ?? "account"],
);
const unbindMessage = computed(() => {
  const current = account.profile;
  if (!current?.bilibiliMid) return "";
  const label = current.bilibiliName
    ? `${current.bilibiliName}（UID ${current.bilibiliMid}）`
    : `UID ${current.bilibiliMid}`;
  return current.role === "user"
    ? `确认解绑 ${label}？解绑后将无法编辑曲库，之后可随时重新绑定。`
    : `确认解绑 ${label}？解绑后可随时重新绑定。`;
});

function show(next: Mode) {
  username.value =
    password.value =
    repeat.value =
    oldPassword.value =
    errorText.value =
      "";
  mode.value = next;
}

function showAccount() {
  if (!account.configured) {
    notify("当前为本地模式，请先配置云端服务");
    return;
  }
  if (account.busy) return;
  if (account.profile)
    show(account.profile.mustChangePassword ? "password" : "account");
  else show("login");
}

function requireAccount() {
  if (account.profile && !account.profile.mustChangePassword) return true;
  showAccount();
  return false;
}

function openBind(options: BindDialogOptions = {}) {
  if (!requireAccount()) return;
  close();
  bindDialog.value?.open(options);
}

type EditReason = "add" | "edit" | "review";
const bindPrompts: Record<EditReason, { hint: string; continueLabel: string }> =
  {
    add: { hint: "绑定 B 站账号后即可添加资源", continueLabel: "继续添加" },
    edit: { hint: "绑定 B 站账号后即可编辑曲库", continueLabel: "进入编辑" },
    review: { hint: "绑定 B 站账号后即可审核曲库", continueLabel: "进入审核" },
  };

function requireEditor(reason: EditReason, onReady?: () => void) {
  if (!requireAccount()) return false;
  if (account.canEdit) return true;
  openBind({ ...bindPrompts[reason], onDone: onReady });
  return false;
}

function startBind(rebind: boolean) {
  if (busy.value) return;
  close();
  bindDialog.value?.open({ rebind });
}

function askUnbind() {
  if (busy.value || !account.profile?.bilibiliMid) return;
  close();
  unbindConfirmOpen.value = true;
}

async function decideUnbind(confirmed: boolean) {
  if (!confirmed) {
    unbindConfirmOpen.value = false;
    return;
  }
  if (unbindBusy.value) return;
  unbindBusy.value = true;
  try {
    await account.unbindBilibili();
    unbindConfirmOpen.value = false;
    notify("已解绑 B 站账号");
  } catch (error) {
    unbindConfirmOpen.value = false;
    notify(errorMessage(error), "error");
  } finally {
    unbindBusy.value = false;
  }
}

async function submit() {
  const action = mode.value;
  if (busy.value || !action || action === "account" || blank.value) return;
  errorText.value = "";
  if ([...password.value].length > 128) {
    errorText.value = "请输入128位以内的密码";
    return;
  }
  if (action !== "login" && password.value !== repeat.value) {
    errorText.value =
      action === "password" ? "两次新密码不一致" : "两次密码不一致";
    return;
  }
  busy.value = true;
  try {
    if (action === "password") {
      await account.updatePassword(oldPassword.value, password.value);
      notify("密码已修改，其他登录已失效");
    } else {
      await account.authenticate(action, username.value.trim(), password.value);
      notify("已登录：" + account.profile?.username);
    }
    if (account.profile?.mustChangePassword) show("password");
    else close();
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}

function close() {
  username.value =
    password.value =
    repeat.value =
    oldPassword.value =
    errorText.value =
      "";
  open.value = false;
}

async function logout() {
  if (busy.value) return;
  busy.value = true;
  errorText.value = "";
  try {
    await account.logout();
    close();
    emit("signedOut");
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}

defineExpose({ showAccount, requireAccount, requireEditor, openBind });
</script>

<template>
  <AppDialog
    v-if="mode"
    :key="mode"
    v-model="open"
    :title="title"
    :form-action="form"
    :focus="form ? 'body' : undefined"
    :pending="busy"
    :dirty="dirty"
    @submit="submit"
    @dismiss="close"
  >
    <template v-if="mode === 'account'">
      <p class="dialog-hint">{{ favorites.favoriteIds.size }} 项收藏已同步</p>
      <fieldset>
        <legend>B 站账号</legend>
        <div class="bili-row" data-bilibili-section>
          <template v-if="account.profile?.bilibiliMid">
            <div class="bili-identity">
              <a
                class="bili-name"
                :href="
                  'https://space.bilibili.com/' + account.profile.bilibiliMid
                "
                target="_blank"
                rel="noreferrer"
                >{{
                  account.profile.bilibiliName ||
                  "UID " + account.profile.bilibiliMid
                }}</a
              >
              <span class="bili-uid"
                >UID {{ account.profile.bilibiliMid }}</span
              >
            </div>
            <div class="bili-actions">
              <button
                type="button"
                data-bilibili-rebind
                :disabled="busy"
                @click="startBind(true)"
              >
                换绑
              </button>
              <button
                type="button"
                class="dialog-danger-action"
                data-bilibili-unbind
                :disabled="busy"
                @click="askUnbind"
              >
                解绑
              </button>
            </div>
          </template>
          <template v-else>
            <span class="bili-empty">未绑定</span>
            <div class="bili-actions">
              <button
                type="button"
                data-bilibili-bind
                :disabled="busy"
                @click="startBind(false)"
              >
                绑定
              </button>
            </div>
          </template>
        </div>
      </fieldset>
      <fieldset>
        <legend>皮肤</legend>
        <div class="skin-picker-options">
          <button
            v-for="option in ['pink', 'blue'] as const"
            :key="option"
            type="button"
            :data-skin-choice="option"
            :aria-pressed="props.skin === option"
            @click="emit('setSkin', option)"
          >
            <span class="skin-swatch" :class="option" aria-hidden="true"></span
            >{{ option === "pink" ? "樱粉" : "蔚蓝" }}
          </button>
        </div>
      </fieldset>
    </template>
    <template v-else>
      <p v-if="mode === 'login'" class="dialog-hint">登录状态保留 30 天。</p>
      <FormField
        v-if="mode === 'password'"
        v-model="oldPassword"
        label="当前密码"
        name="oldPassword"
        type="password"
        maxlength="128"
        autocomplete="current-password"
        autofocus
      />
      <FormField
        v-else
        v-model="username"
        label="用户名"
        name="username"
        maxlength="24"
        autocomplete="username"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="none"
        autofocus
      />
      <FormField
        v-model="password"
        :label="mode === 'password' ? '新密码' : '密码'"
        :name="mode === 'password' ? 'newPassword' : 'password'"
        type="password"
        :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
      />
      <FormField
        v-if="mode !== 'login'"
        v-model="repeat"
        :label="mode === 'password' ? '确认新密码' : '确认密码'"
        name="confirmPassword"
        type="password"
        autocomplete="new-password"
      />
    </template>
    <StatusMessage
      :text="errorText || (busy && mode !== 'account' ? '正在处理…' : '')"
      tone="error"
    />
    <template #actions>
      <template v-if="mode === 'account'">
        <button
          type="button"
          class="dialog-danger-action dialog-leading"
          data-logout
          :disabled="busy"
          @click="logout"
        >
          退出登录
        </button>
        <button
          type="button"
          data-password
          :disabled="busy"
          @click="show('password')"
        >
          修改密码
        </button>
      </template>
      <template v-else>
        <button
          v-if="mode !== 'password'"
          type="button"
          class="text-button dialog-leading"
          data-auth-mode
          :disabled="busy"
          @click="show(mode === 'register' ? 'login' : 'register')"
        >
          {{ mode === "register" ? "已有账号，去登录" : "没有账号，去注册" }}
        </button>
        <button type="submit" :disabled="busy || blank">
          {{
            mode === "password"
              ? "保存新密码"
              : mode === "register"
                ? "注册"
                : "登录"
          }}
        </button>
      </template>
    </template>
  </AppDialog>
  <BilibiliBindDialog ref="bindDialog" />
  <ConfirmDialog
    v-model="unbindConfirmOpen"
    title="解绑 B 站账号"
    :message="unbindMessage"
    confirm-text="确认解绑"
    :pending="unbindBusy"
    @decision="decideUnbind"
  />
</template>

<style scoped>
@layer components {
  .bili-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px 12px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--subtle);
  }
  .bili-identity {
    display: grid;
    gap: 1px;
    min-inline-size: 0;
    flex: 1 1 150px;
  }
  .bili-name {
    color: var(--ink);
    font-weight: 600;
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bili-name:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .bili-uid,
  .bili-empty {
    color: var(--muted);
    font-size: var(--text-small);
  }
  .bili-actions {
    display: flex;
    gap: 6px;
    flex: none;
    margin-inline-start: auto;
  }
  .bili-actions > button {
    min-block-size: 32px;
    padding: 3px 10px;
  }
  .skin-picker-options {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .skin-picker-options > button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-block-size: 40px;
  }
  .skin-picker-options > button[aria-pressed="true"] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .skin-swatch {
    inline-size: 12px;
    block-size: 12px;
    border-radius: 50%;
    flex: none;
  }
  .pink {
    background: #cc2b67;
  }
  .blue {
    background: #1b6cb5;
  }
}
</style>
