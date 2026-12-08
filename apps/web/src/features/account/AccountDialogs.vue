<script setup lang="ts">
import { computed, ref } from "vue";
import AppDialog from "@/components/ui/AppDialog.vue";
import FormField from "@/components/ui/FormField.vue";
import StatusMessage from "@/components/ui/StatusMessage.vue";
import { useNotice } from "@/composables/notice.ts";
import { errorMessage } from "@/services/api/http.ts";
import { useFavoritesStore } from "@/features/favorites/favorites-store.ts";
import { useAccountStore } from "./account-store.ts";

type Mode = "login" | "register" | "account" | "password";
const props = defineProps<{ skin: "pink" | "blue" }>();
const emit = defineEmits<{
  setSkin: [value: "pink" | "blue"];
  signedOut: [];
}>();
const account = useAccountStore();
const favorites = useFavoritesStore();
const notify = useNotice();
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

defineExpose({ showAccount, requireAccount });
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
</template>

<style scoped>
@layer components {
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
