import { apiRequest, isRecord } from "./http.ts";

export interface AccountProfile {
  readonly username: string;
  readonly mustChangePassword: boolean;
  // user | trusted | admin；只有 admin 可以审核
  readonly role: string;
}

function profile(value: unknown): AccountProfile {
  if (!isRecord(value) || typeof value.username !== "string" || !value.username)
    throw new Error("登录状态响应不完整，请重试");
  return {
    username: value.username,
    mustChangePassword: value.must_change_password === true,
    role: typeof value.role === "string" ? value.role : "user",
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
