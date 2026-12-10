import { apiRequest, isRecord } from "./http.ts";

export interface AccountProfile {
  readonly username: string;
  readonly mustChangePassword: boolean;
  // user | trusted | admin：trusted 和 admin 可以整理曲库（排除、删除、改曲名演唱者、整理分类），
  // admin 另外能管理站点（docs/redesign.md §7）
  readonly role: string;
  readonly bilibiliMid: string | null;
  readonly bilibiliName: string | null;
}

export interface BilibiliChallenge {
  readonly code: string;
  readonly expiresAt: string;
}

export interface BilibiliBinding {
  readonly bilibiliMid: string | null;
  readonly bilibiliName: string | null;
}

const optionalText = (value: unknown) =>
  typeof value === "string" && value ? value : null;

function profile(value: unknown): AccountProfile {
  if (!isRecord(value) || typeof value.username !== "string" || !value.username)
    throw new Error("登录状态响应不完整，请重试");
  return {
    username: value.username,
    mustChangePassword: value.must_change_password === true,
    role: typeof value.role === "string" ? value.role : "user",
    bilibiliMid: optionalText(value.bilibili_mid),
    bilibiliName: optionalText(value.bilibili_name),
  };
}

function binding(value: unknown): BilibiliBinding {
  const item = isRecord(value) ? value : {};
  return {
    bilibiliMid: optionalText(item.bilibili_mid),
    bilibiliName: optionalText(item.bilibili_name),
  };
}

export const readAccount = async () =>
  profile(await apiRequest("/users/session"));
export const signIn = async (
  action: "login" | "register",
  username: string,
  password: string,
) =>
  profile(
    await apiRequest("/users/" + action, { body: { username, password } }),
  );
export const signOut = async () => {
  await apiRequest("/users/logout", { body: {} });
};
export const changePassword = async (
  oldPassword: string,
  newPassword: string,
) =>
  profile(
    await apiRequest("/users/password", { body: { oldPassword, newPassword } }),
  );

export async function requestBilibiliChallenge(
  mid: string,
): Promise<BilibiliChallenge> {
  const value = await apiRequest("/users/bilibili/challenge", {
    body: { mid },
  });
  if (
    !isRecord(value) ||
    typeof value.code !== "string" ||
    typeof value.expiresAt !== "string"
  )
    throw new Error("验证码响应不完整，请重试");
  return { code: value.code, expiresAt: value.expiresAt };
}

export const verifyBilibiliBinding = async () =>
  binding(await apiRequest("/users/bilibili/verify", { body: {} }));

export const unbindBilibili = async () =>
  binding(await apiRequest("/users/bilibili", { method: "DELETE", body: {} }));
