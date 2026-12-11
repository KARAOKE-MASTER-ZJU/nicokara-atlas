import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import {
  normalizeBilibiliMid,
  type AccountRole,
  type SessionAccount,
  type UserAccount,
} from "./model.js";

/** 只取当前绑定，UID 在 HTTP 和数据库之间都以无损的十进制字符串传递。 */
export async function currentBilibiliBinding(
  db: DatabaseQuery,
  profileId: string,
) {
  const result = await db.query<{ mid: string; name: string }>(
    "SELECT mid::text, name FROM bilibili_bindings WHERE profile_id=$1 AND unbound_at IS NULL",
    [profileId],
  );
  return result.rows[0] ?? null;
}

/**
 * 按令牌哈希查询未过期的用户会话
 * @param db 数据库查询对象
 * @param hash 会话令牌的 SHA-256 哈希
 * @returns 对应的用户账号信息，会话无效或已过期时返回 undefined
 */
export async function findUserSession(
  db: DatabaseQuery,
  hash: string,
): Promise<SessionAccount | undefined> {
  return (
    await db.query<SessionAccount>(
      `SELECT p.id,p.username,p.must_change_password,p.role,
         EXISTS (SELECT 1 FROM bilibili_bindings b WHERE b.profile_id=p.id AND b.unbound_at IS NULL) AS "bilibiliBound"
       FROM user_sessions s JOIN profiles p ON p.id=s.profile_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT p.disabled`,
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
): Promise<UserAccount | undefined> {
  return (
    await db.query<UserAccount>(
      "INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES ($1,$2,$3,false) ON CONFLICT (lower(username)) DO NOTHING RETURNING id,username,must_change_password,role",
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
 * 清理已过期的用户会话记录
 * @param db 数据库查询对象
 */
export async function clearExpiredUserSessions(db: DatabaseQuery) {
  await db.query("DELETE FROM user_sessions WHERE expires_at<now()");
}

/**
 * 写入有效期 30 天的用户会话记录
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
 * 按令牌哈希删除单条用户会话
 * @param db 数据库查询对象
 * @param hash 会话令牌哈希
 */
export async function deleteUserSession(db: DatabaseQuery, hash: string) {
  await db.query("DELETE FROM user_sessions WHERE token_hash=$1", [hash]);
}

/**
 * 停用时注销会话，并结束其他账号对该账号历史 UID 的绑定。恢复只解除这一个账号带来的限制。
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
  if (row && disabled) {
    // 先等已在写入的绑定事务结束，再用当前目录找出需要解绑的账号。
    await client.query(
      "LOCK TABLE bilibili_bindings IN SHARE ROW EXCLUSIVE MODE",
    );
    await client.query(
      `UPDATE bilibili_bindings SET unbound_at=statement_timestamp()
        WHERE unbound_at IS NULL AND profile_id<>$1
          AND mid IN (SELECT mid FROM bilibili_bindings WHERE profile_id=$1)`,
      [id],
    );
    await deleteAccountSessions(client, id);
  }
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

/** 服务端角色命令按登录用户名定位账号，可授予或收回管理员身份。 */
export async function setRoleByUsername(
  db: DatabaseQuery,
  username: string,
  role: AccountRole,
) {
  return (
    await db.query<{ username: string }>(
      "UPDATE profiles SET role=$2 WHERE lower(username)=lower($1) RETURNING username",
      [username, role],
    )
  ).rows[0];
}

export type UserFilter = "all" | "trusted" | "user" | "admin" | "disabled";
export type UserSort = "changes" | "excluded" | "oldest" | "newest";

export interface UserRow {
  id: string;
  username: string;
  created_at: string;
  role: AccountRole;
  disabled: boolean;
  must_change_password: boolean;
  bilibili_mid: string | null;
  bilibili_name: string | null;
  bilibili_history_mids: string[];
  changes: number;
  songs: number;
  videos: number;
  excluded: number;
  total: number;
}

const filters: Record<UserFilter, string> = {
  all: "true",
  trusted: "p.role='trusted'",
  user: "p.role='user'",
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
 * @param query 用户名里的文字或完整 B 站 UID，UID 匹配历次绑定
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
         coalesce(v.n,0) AS videos,coalesce(v.rejected,0) AS excluded,(count(*) OVER())::int AS total,
         current_bind.mid::text AS bilibili_mid,current_bind.name AS bilibili_name,
         ARRAY(SELECT b.mid::text FROM bilibili_bindings b WHERE b.profile_id=p.id
                 AND b.unbound_at IS NOT NULL AND b.mid IS DISTINCT FROM current_bind.mid
               GROUP BY b.mid ORDER BY max(b.unbound_at) DESC, max(b.id) DESC) AS bilibili_history_mids
         FROM profiles p
         LEFT JOIN bilibili_bindings current_bind ON current_bind.profile_id=p.id AND current_bind.unbound_at IS NULL
         LEFT JOIN edits e ON e.actor='user:'||p.id::text
         LEFT JOIN made_songs s ON s.actor='user:'||p.id::text
         LEFT JOIN made_videos v ON v.actor='user:'||p.id::text
         WHERE ${filters[filter]} AND (p.username ILIKE $1 OR
           p.id IN (SELECT profile_id FROM bilibili_bindings WHERE mid=$4::bigint))
         ORDER BY ${orders[sort]} LIMIT $2 OFFSET $3`,
      [pattern, limit, offset, normalizeBilibiliMid(query)],
    )
  ).rows;
}

/** 各个筛选下的账号数（不看搜索） */
export async function countUsers(db: DatabaseQuery) {
  return (
    await db.query<Record<UserFilter, number>>(
      `SELECT count(*)::int AS all,
         (count(*) FILTER (WHERE role='trusted'))::int AS trusted,
         (count(*) FILTER (WHERE role='user'))::int AS user,
         (count(*) FILTER (WHERE role='admin'))::int AS admin,
         (count(*) FILTER (WHERE disabled))::int AS disabled
         FROM profiles`,
    )
  ).rows[0]!;
}
