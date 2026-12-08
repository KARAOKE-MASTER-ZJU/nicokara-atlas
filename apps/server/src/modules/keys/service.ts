import { randomBytes } from "node:crypto";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { tokenHash } from "@/modules/accounts/credentials.js";
import {
  actorKey,
  canManage,
  checkId,
  fail,
  isRecord,
  newId,
} from "@/modules/catalog/model.js";

// API Key 明文的前缀，用来和登录会话令牌区分
export const KEY_PREFIX = "atk_";

// Key 能做的事：只能领、只能交这些种类的任务（import 对应 import:<企划>，vocal 对应 vocal）
export const KEY_SCOPES = ["import", "vocal"] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

/** 这个 Key 能不能做这种任务 */
export const scopeAllows = (scopes: readonly string[], kind: string) =>
  scopes.some((scope) => kind === scope || kind.startsWith(scope + ":"));

export interface ApiKey {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  scopes: string[];
  revokedAt: string | null;
}

const columns = `id,name,scopes,created_by AS "createdBy",
  to_json(created_at)#>>'{}' AS "createdAt",
  to_json(last_used_at)#>>'{}' AS "lastUsedAt",
  to_json(revoked_at)#>>'{}' AS "revokedAt"`;

function requireAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以管理 API Key", "REVIEW_FORBIDDEN");
}

/**
 * 用 API Key 认证：一个 Key 就是一个外部工作程序（企划导入等），也是一个操作者
 *（日志里记为 key:<id>）。Key 只能调用导入程序接口（http/request.ts 的 workerAccount），
 * 其他接口一律 403。已登记的工作程序见 workers/service.ts 的 listWorkers
 * @returns 有效时返回操作者；不是 API Key 的令牌返回 null
 */
export async function keyActor(
  db: DatabaseQuery,
  token: string,
): Promise<Actor | null> {
  if (!token.startsWith(KEY_PREFIX)) return null;
  const found = await db.query<{ id: string; name: string; scopes: string[] }>(
    `UPDATE api_keys SET last_used_at=now()
      WHERE key_hash=$1 AND revoked_at IS NULL RETURNING id,name,scopes`,
    [tokenHash(token)],
  );
  const row = found.rows[0];
  if (!row) throw fail(401, "API Key 无效或已吊销");
  return { id: row.id, username: row.name, kind: "key", scopes: row.scopes };
}

/**
 * 添加一个工作程序（生成它的 API Key）；明文只在这里返回一次，库里只存哈希
 * @param input { name, scopes? }：scopes 为能做的事（import、vocal），默认只做企划导入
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
  const scopes = isRecord(input) ? (input.scopes ?? ["import"]) : ["import"];
  if (
    !Array.isArray(scopes) ||
    !scopes.length ||
    scopes.some((scope) => !KEY_SCOPES.includes(scope as KeyScope))
  )
    throw fail(400, "请至少选一项它能做的事：" + KEY_SCOPES.join("、"));
  const token = KEY_PREFIX + randomBytes(32).toString("base64url");
  const key = (
    await db.query<ApiKey>(
      `INSERT INTO api_keys(id,name,key_hash,created_by,scopes) VALUES($1,$2,$3,$4,$5)
        RETURNING ${columns}`,
      [
        newId("k"),
        name.trim(),
        tokenHash(token),
        actorKey(actor),
        [...new Set(scopes as string[])],
      ],
    )
  ).rows[0]!;
  return { ...key, token };
}

/** 吊销：这个工作程序立即无法连接，从列表里消失，不能恢复 */
export async function revokeKey(db: DatabaseQuery, id: unknown, actor: Actor) {
  requireAdmin(actor);
  const result = await db.query<ApiKey>(
    `UPDATE api_keys SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1
      RETURNING ${columns}`,
    [checkId(id, "API Key")],
  );
  if (!result.rows[0]) throw fail(404, "没有这个 API Key");
  // 吊销就是去掉这个工作程序，它的存储一并删掉
  await db.query("DELETE FROM key_storage WHERE key_id=$1", [
    result.rows[0].id,
  ]);
  return result.rows[0];
}
