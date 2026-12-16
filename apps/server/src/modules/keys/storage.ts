import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { fail, isRecord } from "@/modules/catalog/model.js";

/**
 * 每个 API Key 一块自己的存储：外挂的工作程序把自己的状态（比如人声检测检查过哪些资源）
 * 存在本站，换机器不丢。本站只存不看；只能用 Key 读写，各 Key 互相看不到。
 */

// 每个 Key 最多几份、每份多大（JSON 文本长度）
export const STORAGE_LIMITS = { names: 20, bytes: 8 * 1024 * 1024 };
const namePattern = /^[a-z0-9][a-z0-9_-]{0,39}$/;

interface Stored {
  name: string;
  value: unknown;
  updatedAt: string;
}
const columns = `name,value,to_json(updated_at)#>>'{}' AS "updatedAt"`;

function owner(actor: Actor) {
  if (actor.kind !== "key")
    throw fail(403, "请用 API Key 调用工作程序接口", "KEY_REQUIRED");
  return actor.id;
}
function checkName(name: string) {
  if (!namePattern.test(name)) throw fail(400, "存储名格式不正确");
  return name;
}

export async function readStorage(
  db: DatabaseQuery,
  name: string,
  actor: Actor,
) {
  const row = (
    await db.query<Stored>(
      `SELECT ${columns} FROM key_storage WHERE key_id=$1 AND name=$2`,
      [owner(actor), checkName(name)],
    )
  ).rows[0];
  if (!row) throw fail(404, "没有这份存储");
  return row;
}

/**
 * 整份写入：{ value, expected? }；带 expected（读到时的 updatedAt）时，别人先改过就 409
 */
export async function writeStorage(
  db: DatabaseQuery,
  name: string,
  input: unknown,
  actor: Actor,
) {
  const key = owner(actor);
  checkName(name);
  if (!isRecord(input) || !("value" in input)) throw fail(400, "请给出 value");
  const text = JSON.stringify(input.value);
  if (Buffer.byteLength(text) > STORAGE_LIMITS.bytes)
    throw fail(413, "单份存储不能超过 8 MB", "STORAGE_TOO_LARGE");
  const expected =
    typeof input.expected === "string" ? input.expected : undefined;
  if (expected !== undefined) {
    const updated = await db.query<Stored>(
      `UPDATE key_storage SET value=$3,updated_at=now()
        WHERE key_id=$1 AND name=$2 AND to_json(updated_at)#>>'{}'=$4 RETURNING ${columns}`,
      [key, name, text, expected],
    );
    if (!updated.rows[0])
      throw fail(409, "这份存储已经被改过，请重读后再写", "STALE");
    return updated.rows[0];
  }
  const count = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM key_storage WHERE key_id=$1 AND name<>$2",
    [key, name],
  );
  if (count.rows[0]!.n >= STORAGE_LIMITS.names)
    throw fail(413, "每个 Key 最多 20 份存储", "STORAGE_TOO_MANY");
  return (
    await db.query<Stored>(
      `INSERT INTO key_storage(key_id,name,value) VALUES($1,$2,$3)
        ON CONFLICT (key_id,name) DO UPDATE SET value=$3,updated_at=now()
        RETURNING ${columns}`,
      [key, name, text],
    )
  ).rows[0]!;
}

export async function deleteStorage(
  db: DatabaseQuery,
  name: string,
  actor: Actor,
) {
  await db.query("DELETE FROM key_storage WHERE key_id=$1 AND name=$2", [
    owner(actor),
    checkName(name),
  ]);
  return { ok: true };
}
