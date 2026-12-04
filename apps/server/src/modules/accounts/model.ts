// 账号基础身份信息
export interface AccountIdentity {
  id: string;
  username: string;
}

// 普通用户账号信息，包含强制改密标记
export interface UserAccount extends AccountIdentity {
  must_change_password: boolean;
  // 用户分级：user | trusted | admin（profiles.role）
  role?: string;
}

// 写入操作执行者，用于权限校验与审计日志
export interface Actor extends AccountIdentity {
  // 操作者类型，如 "user" 或 "admin"
  kind?: string;
  // 普通账号的分级（profiles.role）
  role?: string;
  // API Key 能做的事（api_keys.scopes）
  scopes?: readonly string[];
}

// 用户登录或注册成功后返回的会话信息
export interface UserSessionResponse {
  username: string;
  access_token: string;
  must_change_password: boolean;
  role: string;
}
