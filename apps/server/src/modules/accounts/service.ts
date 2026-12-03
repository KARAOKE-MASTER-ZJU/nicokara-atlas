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

const fail = (message: string, status = 401) =>
  Object.assign(new Error(message), { status });

// Bound the memory used by concurrent password hashes across login and registration.
let activeHashes = 0;
async function withPasswordHashSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeHashes >= 2) throw fail("登录服务繁忙，请稍后重试", 429);
  activeHashes++;
  try {
    return await task();
  } finally {
    activeHashes--;
  }
}

/** 用令牌的哈希查找有效的普通用户会话。调用方要求已改初始密码时，同时检查改密标记。 */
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

/** 给客户端签发新的随机令牌，数据库只保存令牌哈希和所属用户。 */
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
  };
}

export async function registerUser(
  db: DatabaseQuery,
  name: string,
  password: unknown,
) {
  if (typeof password !== "string" || !password.length)
    throw fail("请设置注册密码；旧版页面请刷新后注册", 400);
  if ([...password].length > 128) throw fail("请输入128位以内的密码", 400);
  const hash = await withPasswordHashSlot(() => hashPassword(password));
  const row = await repository.insertUser(db, randomUUID(), name, hash);
  if (!row) throw fail("用户名已被使用", 409);
  return issueUserSession(db, { ...row, must_change_password: false });
}

export async function loginUser(
  db: DatabaseQuery,
  name: string,
  password: unknown,
) {
  if (typeof password !== "string" || [...password].length > 128)
    throw fail("用户名或密码错误");
  const row = await repository.findUserForLogin(db, name);
  // 账号不存在时也计算一次密码哈希，使响应耗时难以透露用户名是否存在。
  const valid = await withPasswordHashSlot(() =>
    row?.password_hash
      ? verifyPassword(password, row.password_hash)
      : hashPassword(password).then(() => false),
  );
  if (!valid || !row) throw fail("用户名或密码错误");
  return issueUserSession(db, row);
}

/** 锁住账号并核验当前密码，在同一事务中改密、注销该账号的旧会话，并给本次请求签发新令牌。 */
export async function changePassword(
  pool: Pool,
  token: string,
  oldPassword: unknown,
  newPassword: unknown,
) {
  const user = await userSession(pool, token, false);
  if (typeof newPassword !== "string" || !newPassword.length)
    throw fail("请输入新密码", 400);
  if ([...newPassword].length > 128) throw fail("请输入128位以内的密码", 400);
  if (typeof oldPassword !== "string" || [...oldPassword].length > 128)
    throw fail("当前密码错误");
  return transaction(pool, async (client) => {
    const row = await repository.findLockedPassword(client, user.id);
    if (
      !(await withPasswordHashSlot(() =>
        verifyPassword(oldPassword, row.password_hash),
      ))
    )
      throw fail("当前密码错误");
    const hash = await withPasswordHashSlot(() => hashPassword(newPassword));
    await repository.updateUserPassword(client, user.id, hash);
    await repository.deleteAccountSessions(client, user.id);
    return issueUserSession(client, { ...user, must_change_password: false });
  });
}

export async function logoutUser(db: DatabaseQuery, token: string) {
  await repository.deleteUserSession(db, tokenHash(token));
}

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
    if (!admin) await scrypt(password, "invalid-admin-timing", 64);
    throw fail("邮箱或密码错误");
  }
  const token = randomBytes(32).toString("base64url");
  await repository.clearExpiredAdminSessions(db);
  await repository.insertAdminSession(db, tokenHash(token), admin.id);
  return { access_token: token, expires_in: 28800 };
}

export async function isAdmin(db: DatabaseQuery, token: unknown) {
  if (!token || typeof token !== "string" || token.length > 256) return false;
  return repository.hasAdminSession(db, tokenHash(token));
}

/** 从会话令牌确定操作者，并区分普通用户和管理员，供权限检查和操作记录使用。 */
export async function resolveActor(
  db: DatabaseQuery,
  token: string,
): Promise<Actor> {
  try {
    return { ...(await userSession(db, token)), kind: "user" };
  } catch (error) {
    if ((error as { status?: number }).status !== 401) throw error;
    if (await isAdmin(db, token)) {
      const row = await repository.findAdminActor(db, tokenHash(token));
      if (row) return { id: row.id, username: row.email, kind: "admin" };
    }
    throw error;
  }
}
