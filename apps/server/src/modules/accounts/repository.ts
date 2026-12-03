import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { AccountIdentity, Actor, UserAccount } from "./model.js";

/**
 * 按令牌哈希查询未过期的普通用户会话
 * @param db 数据库查询对象
 * @param hash 会话令牌的 SHA-256 哈希
 * @returns 对应的用户账号信息，会话无效或已过期时返回 undefined
 */
export async function findUserSession(
  db: DatabaseQuery,
  hash: string,
): Promise<UserAccount | undefined> {
  return (
    await db.query<UserAccount>(
      "SELECT p.id,p.username,p.must_change_password FROM user_sessions s JOIN profiles p ON p.id=s.profile_id WHERE s.token_hash=$1 AND s.expires_at>now()",
      [hash],
    )
  ).rows[0];
}

/**
 * 插入新普通用户，用户名按小写唯一约束去重
 * @param db 数据库查询对象
 * @param id 新用户 UUID
 * @param name 用户名
 * @param hash 密码哈希串
 * @returns 插入成功时返回账号身份，用户名已存在时返回 undefined
 */
export async function insertUser(
  db: DatabaseQuery,
  id: string,
  name: string,
  hash: string,
): Promise<AccountIdentity | undefined> {
  return (
    await db.query<AccountIdentity>(
      "INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES ($1,$2,$3,false) ON CONFLICT (lower(username)) DO NOTHING RETURNING id,username",
      [id, name, hash],
    )
  ).rows[0];
}

/**
 * 按用户名（不区分大小写）查询登录校验所需的账号与密码哈希
 * @param db 数据库查询对象
 * @param name 用户名
 * @returns 账号信息及密码哈希，不存在时返回 undefined
 */
export async function findUserForLogin(
  db: DatabaseQuery,
  name: string,
): Promise<(UserAccount & { password_hash: string | null }) | undefined> {
  return (
    await db.query<UserAccount & { password_hash: string | null }>(
      "SELECT id,username,password_hash,must_change_password FROM profiles WHERE lower(username)=lower($1)",
      [name],
    )
  ).rows[0];
}

/**
 * 清理已过期的普通用户会话记录
 * @param db 数据库查询对象
 */
export async function clearExpiredUserSessions(db: DatabaseQuery) {
  await db.query("DELETE FROM user_sessions WHERE expires_at<now()");
}

/**
 * 写入有效期 30 天的普通用户会话记录
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 * @param accountId 用户 ID
 */
export async function insertUserSession(
  db: DatabaseQuery,
  hash: string,
  accountId: string,
) {
  await db.query(
    "INSERT INTO user_sessions(token_hash,profile_id,expires_at) VALUES ($1,$2,now()+interval '30 days')",
    [hash, accountId],
  );
}

/**
 * 在事务中锁定用户行并读取当前密码哈希，防止并发改密竞态
 * @param client 事务内的数据库连接
 * @param accountId 用户 ID
 * @returns 当前密码哈希记录
 */
export async function findLockedPassword(
  client: PoolClient,
  accountId: string,
) {
  return (
    await client.query<{ password_hash: string | null }>(
      "SELECT password_hash FROM profiles WHERE id=$1 FOR UPDATE",
      [accountId],
    )
  ).rows[0];
}

/**
 * 更新用户密码哈希并清除强制改密标记
 * @param client 事务内的数据库连接
 * @param accountId 用户 ID
 * @param hash 新密码哈希串
 */
export async function updateUserPassword(
  client: PoolClient,
  accountId: string,
  hash: string,
) {
  await client.query(
    "UPDATE profiles SET password_hash=$2,must_change_password=false WHERE id=$1",
    [accountId, hash],
  );
}

/**
 * 删除指定用户的全部会话，用于改密后强制下线其他终端
 * @param client 事务内的数据库连接
 * @param accountId 用户 ID
 */
export async function deleteAccountSessions(
  client: PoolClient,
  accountId: string,
) {
  await client.query("DELETE FROM user_sessions WHERE profile_id=$1", [
    accountId,
  ]);
}

/**
 * 按令牌哈希删除单条普通用户会话
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 */
export async function deleteUserSession(db: DatabaseQuery, hash: string) {
  await db.query("DELETE FROM user_sessions WHERE token_hash=$1", [hash]);
}

/**
 * 按邮箱（不区分大小写）查询已启用的管理员账号
 * @param db 数据库查询对象
 * @param email 管理员邮箱
 * @returns 管理员 ID 与密码哈希，不存在或已禁用时返回 undefined
 */
export async function findAdminForLogin(db: DatabaseQuery, email: string) {
  return (
    await db.query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM admins WHERE lower(email) = lower($1) AND enabled",
      [email],
    )
  ).rows[0];
}

/**
 * 清理已过期的管理员会话记录
 * @param db 数据库查询对象
 */
export async function clearExpiredAdminSessions(db: DatabaseQuery) {
  await db.query("DELETE FROM admin_sessions WHERE expires_at < now()");
}

/**
 * 写入有效期 8 小时的管理员会话记录
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 * @param adminId 管理员 ID
 */
export async function insertAdminSession(
  db: DatabaseQuery,
  hash: string,
  adminId: string,
) {
  await db.query(
    "INSERT INTO admin_sessions(token_hash, admin_id, expires_at) VALUES ($1,$2,now()+interval '8 hours')",
    [hash, adminId],
  );
}

/**
 * 检查令牌哈希是否对应有效且未过期的已启用管理员会话
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 * @returns 是否具备有效管理员会话
 */
export async function hasAdminSession(db: DatabaseQuery, hash: string) {
  const result = await db.query(
    "SELECT 1 FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at > now() AND a.enabled",
    [hash],
  );
  return result.rows.length > 0;
}

/**
 * 按令牌哈希查询有效管理员的身份信息
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 * @returns 管理员 ID 与邮箱，无效时返回 undefined
 */
export async function findAdminActor(db: DatabaseQuery, hash: string) {
  return (
    await db.query<{ id: string; email: string }>(
      "SELECT a.id,a.email FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.enabled",
      [hash],
    )
  ).rows[0];
}

// 账号操作审计表及搜索任务操作者字段的建表与兼容迁移 SQL
export const auditSchema = `CREATE TABLE IF NOT EXISTS account_activity (
 id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
 actor_id text NOT NULL, actor_name text NOT NULL, actor_kind text NOT NULL,
 action text NOT NULL, details jsonb NOT NULL);
 CREATE INDEX IF NOT EXISTS account_activity_time ON account_activity(created_at DESC);
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS actor jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS track_actors jsonb NOT NULL DEFAULT '{}';`;

/**
 * 在当前事务中写入一条账号操作审计记录
 * @param client 事务内的数据库连接
 * @param actor 操作者信息，为空时跳过写入
 * @param action 操作标识，如 `library.edit`
 * @param details 序列化为 JSONB 的操作详情
 */
export async function recordActivity(
  client: PoolClient,
  actor: Actor | null | undefined,
  action: string,
  details: unknown,
) {
  if (!actor) return;
  await client.query(
    "INSERT INTO account_activity(id,actor_id,actor_name,actor_kind,action,details) VALUES($1,$2,$3,$4,$5,$6)",
    [
      randomUUID(),
      actor.id,
      actor.username,
      actor.kind || "user",
      action,
      JSON.stringify(details),
    ],
  );
}
