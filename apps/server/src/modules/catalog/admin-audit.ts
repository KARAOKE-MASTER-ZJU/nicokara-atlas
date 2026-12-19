import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { canManage, fail } from "./model.js";
import type { AuditRow } from "./repository.js";

export function requireAuditAdmin(actor: Actor) {
  if (!canManage(actor))
    throw fail(403, "只有管理员可以查看和撤回这些操作", "REVIEW_FORBIDDEN");
}

/** 日志、批次和游标都用十进制文本，保留数据库 bigint 的精度。 */
export function auditId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{0,18}$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw fail(400, "日志或批次编号不正确");
  return value;
}

type Query = Record<string, string | string[] | undefined>;

const projection = `a.id::text,to_json(a.at)#>>'{}' AS at,a.actor,a.entity,a.entity_id,a.action,
  a.before,a.after,a.reverts::text,a.revert_batch_id::text AS "revertBatchId"`;

/** 管理员按操作者、对象或批次查日志。批次查询保留执行当时的判断，成功标记按全部批次累计。 */
export async function adminAudit(pool: Pool, query: Query, actor: Actor) {
  requireAuditAdmin(actor);
  const args: unknown[] = [];
  const param = (value: unknown) => "$" + args.push(value);
  const conditions: string[] = [];
  const single = (key: string) => {
    const value = query[key];
    if (Array.isArray(value)) throw fail(400, key + " 不能重复");
    return value;
  };
  const option = (key: string, allowed: string[]) => {
    const value = single(key);
    if (value !== undefined && !allowed.includes(value))
      throw fail(400, key + " 取值不正确");
    return value;
  };
  const actors = query.actor;
  if (actors !== undefined)
    conditions.push(`a.actor=ANY(${param([actors].flat())}::text[])`);
  for (const [name, op] of [
    ["from", ">="],
    ["to", "<"],
  ] as const) {
    const value = single(name);
    if (value === undefined) continue;
    if (
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(
        value,
      ) ||
      !Number.isFinite(Date.parse(value))
    )
      throw fail(400, name + " 需要带时区的时间");
    conditions.push(`a.at ${op} ${param(value)}::timestamptz`);
  }
  const entity = option("entity", ["song", "video", "category", "artist"]);
  const entityId = single("entityId");
  const action = option("action", [
    "create",
    "update",
    "delete",
    "reorder",
    "revert",
  ]);
  const status = option("revertStatus", ["none", "partial", "full"]);
  if (entity) conditions.push("a.entity=" + param(entity));
  if (entityId !== undefined) conditions.push("a.entity_id=" + param(entityId));
  if (action) conditions.push("a.action=" + param(action));
  if (status) conditions.push("marks.status=" + param(status));
  const cursor = single("cursor");
  if (cursor !== undefined)
    conditions.push("a.id<" + param(auditId(cursor)) + "::bigint");
  const size = single("limit") ?? "50";
  if (!/^[1-9]\d*$/.test(size) || Number(size) > 200)
    throw fail(400, "每页需为 1 至 200 条");
  const limit = Number(size);
  const batchId = single("batchId");
  const outcome = option("outcome", [
    "applied",
    "skipped",
    "alreadyReverted",
    "unsupported",
  ]);
  if (outcome && batchId === undefined)
    throw fail(400, "按批次结果筛选时请提供 batchId");
  let fieldFilter = "f.outcome='applied'";
  if (batchId !== undefined) {
    fieldFilter = "f.batch_id=" + param(auditId(batchId)) + "::bigint";
    if (outcome) fieldFilter += " AND f.outcome=" + param(outcome);
    conditions.push(
      `EXISTS(SELECT 1 FROM audit_revert_fields f WHERE f.audit_id=a.id AND ${fieldFilter})`,
    );
  }
  const result = await pool
    .query(
      `SELECT ${projection}, marks.status AS "revertStatus",
       coalesce((SELECT jsonb_agg(f.detail || jsonb_build_object('field',f.field,'outcome',f.outcome,
           'batchId',f.batch_id::text,'reverseId',f.reverse_id::text) ORDER BY f.field)
         FROM audit_revert_fields f WHERE f.audit_id=a.id AND ${fieldFilter}),'[]') AS fields
     FROM audit_log a CROSS JOIN LATERAL (
       SELECT CASE WHEN count(*) FILTER (WHERE f.outcome='applied')=0 THEN 'none'
         WHEN count(*) FILTER (WHERE f.outcome='applied')=count(DISTINCT f.field) THEN 'full'
         ELSE 'partial' END AS status FROM audit_revert_fields f WHERE f.audit_id=a.id
     ) marks
     ${conditions.length ? "WHERE " + conditions.join(" AND ") : ""}
     ORDER BY a.id DESC LIMIT ${param(limit + 1)}`,
      args,
    )
    .catch((error: { code?: string }) => {
      if (["22007", "22008", "22009"].includes(error.code ?? ""))
        throw fail(400, "时间范围不正确");
      throw error;
    });
  const items = result.rows
    .slice(0, limit)
    .map(({ entity_id, ...row }) => ({ ...row, entityId: entity_id }));
  const batch =
    batchId === undefined
      ? undefined
      : ((
          await pool.query(
            "SELECT id::text,actor,to_json(at)#>>'{}' AS at FROM audit_revert_batches WHERE id=$1",
            [batchId],
          )
        ).rows[0] ?? null);
  return {
    items,
    nextCursor: result.rows.length > limit ? result.rows[limit - 1].id : null,
    batch,
  };
}

export interface HistoryRow extends AuditRow {
  applied: Record<string, { batchId: string; reverseId: string }>;
}

/** 只读选中对象从最早所选日志起的完整历史，操作者和时间筛选不会截掉挡在中间的编辑。 */
export async function relevantHistory(client: PoolClient, ids: string[]) {
  const result = await client.query<HistoryRow>(
    `
    WITH selected AS (
      SELECT entity,entity_id,min(id) AS first FROM audit_log WHERE id=ANY($1::bigint[])
      GROUP BY entity,entity_id
    )
    SELECT ${projection},coalesce((SELECT jsonb_object_agg(f.field,
      jsonb_build_object('batchId',f.batch_id::text,'reverseId',f.reverse_id::text))
      FROM audit_revert_fields f WHERE f.audit_id=a.id AND f.outcome='applied'),'{}') AS applied
    FROM selected s JOIN audit_log a ON a.entity=s.entity AND a.entity_id=s.entity_id AND a.id>=s.first
    WHERE (a.entity IN ('song','video') AND a.action<>'revert') OR a.id=ANY($1::bigint[])
    ORDER BY a.id DESC`,
    [ids],
  );
  return result.rows;
}
