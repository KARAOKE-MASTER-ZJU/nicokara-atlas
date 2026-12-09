import { keyActor } from "@/modules/keys/service.js";
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import type { DatabaseQuery } from "@/infra/db/database.js";
import {
  hashPassword,
  verifyPassword,
  tokenHash,
  scrypt,
} from "./credentials.js";
import type { Actor, UserAccount, UserSessionResponse } from "./model.js";
import * as repository from "./repository.js";
import { canManage } from "@/modules/catalog/model.js";
import { recentlyThrottled } from "@/modules/catalog/quota.js";

// 构造带 HTTP 状态码的认证错误对象
const fail = (message: string, status = 401) =>
  Object.assign(new Error(message), { status });

// 限制并发密码哈希数量，防止登录和注册峰值时 scrypt 耗尽内存
let activeHashes = 0;

/**
 * 在并发槽位上限（最多 2 个）内执行密码哈希任务，超限时抛出 429
 * @param task 需要执行的异步哈希或校验函数
 * @returns 任务返回值
 */
async function withPasswordHashSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeHashes >= 2) throw fail("登录服务繁忙，请稍后重试", 429);
  activeHashes++;
  try {
    return await task();
  } finally {
    activeHashes--;
  }
}

/**
 * 校验普通用户会话令牌并返回对应账号
 * @param db 数据库查询对象
 * @param token 客户端传入的会话令牌
 * @param requireChanged 是否要求用户已完成初始密码修改
 * @returns 当前登录用户账号信息
 */
export async function userSession(
  db: DatabaseQuery,
  token: string,
  requireChanged = false,
): Promise<UserAccount> {
  if (!token || token.length > 256) throw fail("请先登录");
  const row = await repository.findUserSession(db, tokenHash(token));
  if (!row) throw fail("登录已失效，请重新登录");
  if (requireChanged && row.must_change_password)
    throw fail("请先修改初始密码", 403);
  return row;
}

/**
 * 为用户签发新的随机令牌并写入会话表，数据库仅保存令牌哈希
 * @param db 数据库查询对象（可为事务连接）
 * @param row 目标用户账号信息
 * @returns 返回给客户端的会话响应体
 */
async function issueUserSession(
  db: DatabaseQuery,
  row: UserAccount,
): Promise<UserSessionResponse> {
  const token = randomBytes(32).toString("base64url");
  await repository.clearExpiredUserSessions(db);
  await repository.insertUserSession(db, tokenHash(token), row.id);
  return {
    username: row.username,
    access_token: token,
    must_change_password: row.must_change_password,
    role: row.role ?? "user",
  };
}

/**
 * 注册新普通用户并立即签发登录会话
 * @param db 数据库查询对象
 * @param name 用户名
 * @param password 明文密码
 * @returns 新建账号的会话响应体
 */
export async function registerUser(
  db: DatabaseQuery,
  name: string,
  password: unknown,
) {
  if (typeof password !== "string" || !password.length)
    throw fail("请设置注册密码；旧版页面请刷新后注册", 400);
  if ([...password].length > 128) throw fail("请输入128位以内的密码", 400);
  const hash = await withPasswordHashSlot(() => hashPassword(password));
  // 用户名按 lower(username) 唯一约束插入，冲突时返回 409
  const row = await repository.insertUser(db, randomUUID(), name, hash);
  if (!row) throw fail("用户名已被使用", 409);
  return issueUserSession(db, { ...row, must_change_password: false });
}

/**
 * 校验普通用户凭证并签发登录会话
 * @param db 数据库查询对象
 * @param name 用户名
 * @param password 明文密码
 * @returns 登录成功后的会话响应体
 */
export async function loginUser(
  db: DatabaseQuery,
  name: string,
  password: unknown,
) {
  if (typeof password !== "string" || [...password].length > 128)
    throw fail("用户名或密码错误");
  const row = await repository.findUserForLogin(db, name);
  // 账号不存在时也执行一次密码哈希，拉齐响应耗时以防枚举用户名
  const valid = await withPasswordHashSlot(() =>
    row?.password_hash
      ? verifyPassword(password, row.password_hash)
      : hashPassword(password).then(() => false),
  );
  if (!valid || !row) throw fail("用户名或密码错误");
  if (row.disabled) throw fail("这个账号已被管理员停用", 403);
  return issueUserSession(db, row);
}

/**
 * 在事务中锁住用户行、核验旧密码并更新为新密码，同时注销旧会话并签发新令牌
 * @param pool 数据库连接池
 * @param token 当前请求携带的会话令牌
 * @param oldPassword 当前密码
 * @param newPassword 新密码
 * @returns 改密后签发的新会话响应体
 */
export async function changePassword(
  pool: Pool,
  token: string,
  oldPassword: unknown,
  newPassword: unknown,
) {
  // 允许仍处于 must_change_password 状态的用户进入改密流程
  const user = await userSession(pool, token, false);
  if (typeof newPassword !== "string" || !newPassword.length)
    throw fail("请输入新密码", 400);
  if ([...newPassword].length > 128) throw fail("请输入128位以内的密码", 400);
  if (typeof oldPassword !== "string" || [...oldPassword].length > 128)
    throw fail("当前密码错误");
  return transaction(pool, async (client) => {
    // 对 profiles 行加 FOR UPDATE 锁，串行化同一账号的并发改密请求
    const row = await repository.findLockedPassword(client, user.id);
    if (
      !(await withPasswordHashSlot(() =>
        verifyPassword(oldPassword, row.password_hash),
      ))
    )
      throw fail("当前密码错误");
    const hash = await withPasswordHashSlot(() => hashPassword(newPassword));
    // 同一事务内原子完成改密、清空旧会话并签发新会话
    await repository.updateUserPassword(client, user.id, hash);
    await repository.deleteAccountSessions(client, user.id);
    return issueUserSession(client, { ...user, must_change_password: false });
  });
}

/**
 * 注销指定令牌对应的普通用户会话
 * @param db 数据库查询对象
 * @param token 会话令牌
 */
export async function logoutUser(db: DatabaseQuery, token: string) {
  await repository.deleteUserSession(db, tokenHash(token));
}

/**
 * 校验管理员邮箱与密码并签发 8 小时会话令牌
 * @param db 数据库查询对象
 * @param email 管理员邮箱
 * @param password 明文密码
 * @returns 管理员访问令牌及过期秒数
 */
export async function loginAdmin(
  db: DatabaseQuery,
  email: unknown,
  password: unknown,
) {
  if (
    typeof email !== "string" ||
    typeof password !== "string" ||
    password.length > 1024
  )
    throw fail("邮箱或密码错误");
  const admin = await repository.findAdminForLogin(db, email.trim());
  if (!admin || !(await verifyPassword(password, admin.password_hash))) {
    // 管理员不存在时补做一次 scrypt 计算，避免通过耗时区分邮箱是否存在
    if (!admin) await scrypt(password, "invalid-admin-timing", 64);
    throw fail("邮箱或密码错误");
  }
  const token = randomBytes(32).toString("base64url");
  await repository.clearExpiredAdminSessions(db);
  await repository.insertAdminSession(db, tokenHash(token), admin.id);
  return { access_token: token, expires_in: 28800 };
}

/**
 * 检查令牌是否对应有效的管理员会话
 * @param db 数据库查询对象
 * @param token 会话令牌
 * @returns 是否为有效管理员
 */
export async function isAdmin(db: DatabaseQuery, token: unknown) {
  if (!token || typeof token !== "string" || token.length > 256) return false;
  return repository.hasAdminSession(db, tokenHash(token));
}

/**
 * 从会话令牌解析操作者身份，依次尝试普通用户与管理员
 * @param db 数据库查询对象
 * @param token 会话令牌
 * @returns 带 kind 标识的操作者对象
 */
export async function resolveActor(
  db: DatabaseQuery,
  token: string,
): Promise<Actor> {
  // 外部工作程序用 API Key（Authorization: Bearer atk_…）
  const key = await keyActor(db, token);
  if (key) return key;
  try {
    return { ...(await userSession(db, token)), kind: "user" };
  } catch (error) {
    // 仅在普通用户未认证（401）时回退检查管理员会话，其他错误直接透传
    if ((error as { status?: number }).status !== 401) throw error;
    if (await isAdmin(db, token)) {
      const row = await repository.findAdminActor(db, tokenHash(token));
      if (row) return { id: row.id, username: row.email, kind: "admin" };
    }
    throw error;
  }
}

/**
 * 管理员停用或恢复一个普通账号（发现捣乱时用），或把它设为受信任 / 取消受信任；管理员账号不改
 * @param input { disabled?: boolean, role?: "user" | "trusted" }，至少给一项
 */
export async function changeUser(
  pool: Pool,
  id: string,
  input: unknown,
  actor: Actor,
) {
  if (!canManage(actor)) throw fail("只有管理员可以管理账号", 403);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail("没有这个账号", 404);
  const { disabled, role } = (input ?? {}) as {
    disabled?: unknown;
    role?: unknown;
  };
  if (disabled !== undefined && typeof disabled !== "boolean")
    throw fail("disabled 必须是 true 或 false", 400);
  if (role !== undefined && role !== "user" && role !== "trusted")
    throw fail("role 只能是 user 或 trusted", 400);
  if (disabled === undefined && role === undefined)
    throw fail("没有要改的内容", 400);
  const row = await transaction(pool, async (client) => {
    let row: { username: string } | undefined;
    if (role !== undefined)
      row = await repository.setUserRole(client, id, role);
    if (disabled !== undefined && (role === undefined || row))
      row = await repository.setUserDisabled(client, id, disabled);
    return row;
  });
  if (!row) throw fail("没有这个账号，或它是管理员", 404);
  return {
    id,
    username: row.username,
    ...(disabled === undefined ? {} : { disabled }),
    ...(role === undefined ? {} : { role }),
  };
}

export const USERS_PAGE = 20;
const userFilters = ["all", "trusted", "user", "admin", "disabled"] as const;
const userSorts = ["changes", "excluded", "oldest", "newest"] as const;
const pick = <T extends string>(options: readonly T[], value: unknown) =>
  options.includes(value as T) ? (value as T) : options[0]!;

/**
 * 用户管理页（管理员）：按用户名找、按分级或停用筛选、排序、分页列出账号，
 * 附上累计修改条数、新建的歌与资源、其中被排除的资源，以及近 24 小时是否被限流过
 * @param input { q?, filter?, sort?, page? }（查询参数）
 */
export async function listUsers(
  db: DatabaseQuery,
  input: Record<string, unknown>,
  actor: Actor,
) {
  if (!canManage(actor)) throw fail("只有管理员可以管理账号", 403);
  const query = typeof input.q === "string" ? input.q.trim().slice(0, 64) : "";
  const page = Math.max(1, Math.trunc(Number(input.page)) || 1);
  const [rows, counts] = await Promise.all([
    repository.listUsers(db, {
      query,
      filter: pick(userFilters, input.filter),
      sort: pick(userSorts, input.sort),
      limit: USERS_PAGE,
      offset: (page - 1) * USERS_PAGE,
    }),
    repository.countUsers(db),
  ]);
  const throttled = recentlyThrottled();
  return {
    users: rows.map((row) => ({
      id: row.id,
      username: row.username,
      createdAt: row.created_at,
      role: row.role === "admin" || row.role === "trusted" ? row.role : "user",
      disabled: row.disabled,
      mustChangePassword: row.must_change_password,
      changes: row.changes,
      songs: row.songs,
      videos: row.videos,
      excluded: row.excluded,
      throttled: throttled.has("user:" + row.id),
    })),
    total: rows[0]?.total ?? 0,
    page,
    pageSize: USERS_PAGE,
    counts,
  };
}
