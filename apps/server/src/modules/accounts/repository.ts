import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { AccountIdentity, UserAccount } from "./model.js";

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
      "SELECT p.id,p.username,p.must_change_password,p.role FROM user_sessions s JOIN profiles p ON p.id=s.profile_id WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT p.disabled",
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
      "INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES ($1,$2,$3,false) ON CONFLICT (lower(username)) DO NOTHING RETURNING id,username,role",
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
): Promise<
  | (UserAccount & { password_hash: string | null; disabled: boolean })
  | undefined
> {
  return (
    await db.query<
      UserAccount & { password_hash: string | null; disabled: boolean }
    >(
      "SELECT id,username,password_hash,must_change_password,role,disabled FROM profiles WHERE lower(username)=lower($1)",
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

/**
 * 停用或恢复一个普通账号；停用时一并删掉它的会话
 * @returns 账号的用户名与分级；没有这个账号时返回 undefined
 */
export async function setUserDisabled(
  client: PoolClient,
  id: string,
  disabled: boolean,
) {
  const row = (
    await client.query<{ username: string; role: string }>(
      "UPDATE profiles SET disabled=$2 WHERE id=$1 AND role<>'admin' RETURNING username,role",
      [id, disabled],
    )
  ).rows[0];
  if (row && disabled)
    await client.query("DELETE FROM user_sessions WHERE profile_id=$1", [id]);
  return row;
}

/** 改普通账号的分级（user / trusted）；管理员账号不改 */
export async function setUserRole(
  client: PoolClient,
  id: string,
  role: "user" | "trusted",
) {
  return (
    await client.query<{ username: string; disabled: boolean }>(
      "UPDATE profiles SET role=$2 WHERE id=$1 AND role<>'admin' RETURNING username,disabled",
      [id, role],
    )
  ).rows[0];
}

export type UserFilter = "all" | "trusted" | "user" | "admin" | "disabled";
export type UserSort = "changes" | "excluded" | "oldest" | "newest";

export interface UserRow {
  id: string;
  username: string;
  created_at: string;
  role: string;
  disabled: boolean;
  must_change_password: boolean;
  changes: number;
  songs: number;
  videos: number;
  excluded: number;
  total: number;
}

// 普通账号：role 不是 trusted 或 admin 的都算（列的默认值是 user）
const filters: Record<UserFilter, string> = {
  all: "true",
  trusted: "p.role='trusted'",
  user: "p.role NOT IN ('trusted','admin')",
  admin: "p.role='admin'",
  disabled: "p.disabled",
};
const orders: Record<UserSort, string> = {
  changes: "changes DESC,p.username",
  excluded: "excluded DESC,changes DESC,p.username",
  oldest: "p.created_at,p.username",
  newest: "p.created_at DESC,p.username",
};

/**
 * 用户管理页的一页账号：累计修改条数（操作日志）、新建的歌与资源数、其中被排除的资源数
 * @param query 用户名里包含的文字（不区分大小写），空表示不按名字找
 */
export async function listUsers(
  db: DatabaseQuery,
  {
    query,
    filter,
    sort,
    limit,
    offset,
  }: {
    query: string;
    filter: UserFilter;
    sort: UserSort;
    limit: number;
    offset: number;
  },
) {
  const pattern = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
  return (
    await db.query<UserRow>(
      `WITH edits AS (
         SELECT actor,count(*)::int AS n FROM audit_log WHERE actor LIKE 'user:%' GROUP BY actor
       ), made_songs AS (
         SELECT created_by AS actor,count(*)::int AS n FROM songs WHERE created_by LIKE 'user:%' GROUP BY created_by
       ), made_videos AS (
         SELECT created_by AS actor,count(*)::int AS n,
           (count(*) FILTER (WHERE status='rejected'))::int AS rejected
           FROM videos WHERE created_by LIKE 'user:%' GROUP BY created_by
       )
       SELECT p.id::text,p.username,to_json(p.created_at)#>>'{}' AS created_at,p.role,p.disabled,
         p.must_change_password,coalesce(e.n,0) AS changes,coalesce(s.n,0) AS songs,
         coalesce(v.n,0) AS videos,coalesce(v.rejected,0) AS excluded,(count(*) OVER())::int AS total
         FROM profiles p
         LEFT JOIN edits e ON e.actor='user:'||p.id::text
         LEFT JOIN made_songs s ON s.actor='user:'||p.id::text
         LEFT JOIN made_videos v ON v.actor='user:'||p.id::text
         WHERE ${filters[filter]} AND p.username ILIKE $1
         ORDER BY ${orders[sort]} LIMIT $2 OFFSET $3`,
      [pattern, limit, offset],
    )
  ).rows;
}

/** 各个筛选下的账号数（不看搜索） */
export async function countUsers(db: DatabaseQuery) {
  return (
    await db.query<Record<UserFilter, number>>(
      `SELECT count(*)::int AS all,
         (count(*) FILTER (WHERE role='trusted'))::int AS trusted,
         (count(*) FILTER (WHERE role NOT IN ('trusted','admin')))::int AS user,
         (count(*) FILTER (WHERE role='admin'))::int AS admin,
         (count(*) FILTER (WHERE disabled))::int AS disabled
         FROM profiles`,
    )
  ).rows[0]!;
}
