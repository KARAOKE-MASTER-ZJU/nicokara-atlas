// 账号基础身份信息
export interface AccountIdentity {
  id: string;
  username: string;
}

export type AccountRole = "user" | "trusted" | "admin";

/** 校验 UID 并转成十进制字符串。数字参数须能无损表示，字符串允许使用完整的 bigint 范围。 */
export function normalizeBilibiliMid(input: unknown): string | null {
  const text =
    typeof input === "string"
      ? input.trim()
      : Number.isSafeInteger(input)
        ? String(input)
        : "";
  if (!/^\d{1,19}$/.test(text)) return null;
  const mid = BigInt(text);
  return mid > 0n && mid <= 9223372036854775807n ? mid.toString() : null;
}

// 已登录账号的信息
export interface UserAccount extends AccountIdentity {
  must_change_password: boolean;
  role: AccountRole;
}

export interface SessionAccount extends UserAccount {
  bilibiliBound: boolean;
}

// 写入操作执行者，用于权限校验与审计日志
export interface Actor extends AccountIdentity {
  kind?: "user" | "key" | "system";
  // 登录账号的权限取自 profiles.role
  role?: AccountRole;
  // 登录账号本次请求的绑定状态，来自当前会话查询。
  bilibiliBound?: boolean;
  // API Key 能做的事（api_keys.scopes）
  scopes?: readonly string[];
}

// 用户登录或注册成功后返回的会话信息
export interface UserSessionResponse {
  username: string;
  access_token: string;
  must_change_password: boolean;
  role: AccountRole;
  bilibili_mid: string | null;
  bilibili_name: string | null;
}
