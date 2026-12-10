import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import {
  changePassword,
  readAccount,
  signIn,
  signOut,
  unbindBilibili as unbindBilibiliRequest,
} from "@/services/api/account-client.ts";
import type { AccountProfile } from "@/services/api/account-client.ts";
import { ApiError, errorMessage } from "@/services/api/http.ts";

export const useAccountStore = defineStore("account", () => {
  const session = shallowRef<{ profile: AccountProfile | null; epoch: number }>(
    { profile: null, epoch: 0 },
  );
  const profile = computed(() => session.value.profile);
  const isAdmin = computed(() => session.value.profile?.role === "admin");
  // 受信任账号和管理员可以整理曲库；普通账号只能补充（服务器同样检查，见 canCurate）
  const canCurate = computed(
    () => isAdmin.value || session.value.profile?.role === "trusted",
  );
  // 受信任、管理员或已绑定 B 站的普通账号可以编辑曲库（仅控制界面显示，拦截以服务端为准）
  const canEdit = computed(
    () => canCurate.value || session.value.profile?.bilibiliMid != null,
  );
  const epoch = computed(() => session.value.epoch);
  const configured = ref(false);
  const busy = ref(false);
  const restoreError = ref("");

  function adopt(value: AccountProfile | null) {
    session.value = {
      profile: value,
      epoch: epoch.value + Number(profile.value?.username !== value?.username),
    };
  }

  async function exclusive(operation: () => Promise<void>) {
    if (busy.value) throw new Error("账户操作正在处理，请稍候");
    busy.value = true;
    try {
      await operation();
    } finally {
      busy.value = false;
    }
  }

  async function initialize(enabled: boolean) {
    configured.value = enabled;
    if (!enabled) return;
    await exclusive(async () => {
      try {
        adopt(await readAccount());
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401))
          restoreError.value = "登录状态恢复失败：" + errorMessage(error);
      }
    });
  }

  let refreshing: Promise<void> | null = null;
  async function refresh() {
    if (!configured.value) return;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        adopt(await readAccount());
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) adopt(null);
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function authenticate(
    action: "login" | "register",
    username: string,
    password: string,
  ) {
    await exclusive(async () => {
      adopt(await signIn(action, username, password));
      restoreError.value = "";
    });
  }

  async function logout() {
    await exclusive(async () => {
      await signOut();
      adopt(null);
    });
  }

  async function updatePassword(old: string, next: string) {
    await exclusive(async () => {
      adopt(await changePassword(old, next));
    });
  }

  function applyBilibiliBinding(
    bilibiliMid: string | null,
    bilibiliName: string | null,
  ) {
    const current = session.value.profile;
    if (!current) return;
    adopt({ ...current, bilibiliMid, bilibiliName });
  }

  async function unbindBilibili() {
    await exclusive(async () => {
      const next = await unbindBilibiliRequest();
      applyBilibiliBinding(next.bilibiliMid, next.bilibiliName);
    });
  }

  function expire(expectedEpoch: number) {
    if (epoch.value === expectedEpoch) adopt(null);
  }

  return {
    profile,
    isAdmin,
    canCurate,
    canEdit,
    epoch,
    configured,
    busy,
    restoreError,
    initialize,
    refresh,
    authenticate,
    logout,
    updatePassword,
    applyBilibiliBinding,
    unbindBilibili,
    expire,
  };
});
