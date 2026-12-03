import { randomBytes } from "node:crypto";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { tokenHash } from "@/modules/accounts/credentials.js";
import {
  actorKey,
  canReview,
  checkId,
  fail,
  isRecord,
  newId,
} from "@/modules/catalog/model.js";

// API Key 明文的前缀，用来和登录会话令牌区分
export const KEY_PREFIX = "atk_";

export interface ApiKey {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const columns = `id,name,created_by AS "createdBy",
  to_json(created_at)#>>'{}' AS "createdAt",
  to_json(last_used_at)#>>'{}' AS "lastUsedAt",
  to_json(revoked_at)#>>'{}' AS "revokedAt"`;

function requireAdmin(actor: Actor) {
  if (!canReview(actor))
    throw fail(403, "只有管理员可以管理 API Key", "REVIEW_FORBIDDEN");
}

/**
 * 用 API Key 认证：Key 本身就是一个操作者（日志里记为 key:<id>），权限等同管理员。
 * 外部工作程序（企划导入等）用它调接口
 * @returns 有效时返回操作者；不是 API Key 的令牌返回 null
 */
export async function keyActor(
  db: DatabaseQuery,
  token: string,
): Promise<Actor | null> {
  if (!token.startsWith(KEY_PREFIX)) return null;
  const found = await db.query<{ id: string; name: string }>(
    `UPDATE api_keys SET last_used_at=now()
      WHERE key_hash=$1 AND revoked_at IS NULL RETURNING id,name`,
    [tokenHash(token)],
  );
  const row = found.rows[0];
  if (!row) throw fail(401, "API Key 无效或已吊销");
  return { id: row.id, username: row.name, kind: "key", role: "admin" };
}

export async function listKeys(db: DatabaseQuery, actor: Actor) {
  requireAdmin(actor);
  return (
    await db.query<ApiKey>(
      `SELECT ${columns} FROM api_keys ORDER BY created_at DESC`,
    )
  ).rows;
}

/**
 * 生成一个 API Key；明文只在这里返回一次，库里只存哈希
 * @param input { name }
 */
export async function createKey(
  db: DatabaseQuery,
  input: unknown,
  actor: Actor,
) {
  requireAdmin(actor);
  const name = isRecord(input) ? input.name : undefined;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 40)
    throw fail(400, "请填写 1 到 40 个字符的名称");
  const token = KEY_PREFIX + randomBytes(32).toString("base64url");
  const key = (
    await db.query<ApiKey>(
      `INSERT INTO api_keys(id,name,key_hash,created_by) VALUES($1,$2,$3,$4)
        RETURNING ${columns}`,
      [newId("k"), name.trim(), tokenHash(token), actorKey(actor)],
    )
  ).rows[0]!;
  return { ...key, token };
}

/** 吊销：立即失效，不能恢复 */
export async function revokeKey(db: DatabaseQuery, id: unknown, actor: Actor) {
  requireAdmin(actor);
  const result = await db.query<ApiKey>(
    `UPDATE api_keys SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1
      RETURNING ${columns}`,
    [checkId(id, "API Key")],
  );
  if (!result.rows[0]) throw fail(404, "没有这个 API Key");
  return result.rows[0];
}
