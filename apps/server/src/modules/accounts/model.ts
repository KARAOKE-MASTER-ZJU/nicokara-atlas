// 账号基础身份信息
export interface AccountIdentity {
  id: string;
  username: string;
}

export type AccountRole = "user" | "trusted" | "admin";

// 已登录账号的信息
export interface UserAccount extends AccountIdentity {
  must_change_password: boolean;
  role: AccountRole;
}

// 写入操作执行者，用于权限校验与审计日志
export interface Actor extends AccountIdentity {
  kind?: "user" | "key" | "system";
  // 登录账号的权限取自 profiles.role
  role?: AccountRole;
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
