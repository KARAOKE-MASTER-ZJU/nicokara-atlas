import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { transaction } from "@/infra/db/database.js";
import { catalogTransaction } from "./repository.js";
import { actorKey, fail, isRecord } from "./model.js";
import { auditId, relevantHistory, requireAuditAdmin } from "./admin-audit.js";
import {
  catalogFacts,
  catalogConflicts,
  explainBlockedAttachments,
  writeCatalog,
} from "./revert-catalog.js";
import { planHistory } from "./revert-plan.js";
import type { Conflict, EntryResult } from "./revert-plan.js";

/** 持久化本次判断，包括整条跳过的分类日志。以前成功过的字段只引用原批次。 */
async function saveResults(
  client: PoolClient,
  batchId: string,
  items: EntryResult[],
) {
  const rows: {
    auditId: string;
    field: string | null;
    outcome: string;
    reverseId?: string;
    detail: object;
  }[] = [];
  for (const item of items) {
    if (item.outcome === "unsupported")
      rows.push({
        auditId: item.auditId,
        field: null,
        outcome: "unsupported",
        detail: { reason: item.reason },
      });
    for (const { field, outcome, reverseId, ...detail } of item.fields) {
      rows.push({ auditId: item.auditId, field, outcome, reverseId, detail });
    }
    if (item.outcome === "wouldRevert") item.outcome = "applied";
  }
  await client.query(
    `INSERT INTO audit_revert_fields(batch_id,audit_id,field,outcome,detail,reverse_id)
    SELECT $1,r."auditId"::bigint,r.field,r.outcome,r.detail,r."reverseId"::bigint
    FROM jsonb_to_recordset($2::jsonb) AS r("auditId" text,field text,outcome text,detail jsonb,"reverseId" text)`,
    [batchId, JSON.stringify(rows)],
  );
}

/** 原操作一旦写入就不再改。先按操作类型决定要保护哪些写入，执行的依据仍在事务里重读。 */
async function changesReferences(pool: Pool, ids: string[]) {
  const result = await pool.query<{ needed: boolean }>(
    `SELECT count(*)<>cardinality($1::bigint[]) OR coalesce(bool_or(
    entity IN ('song','video') AND (action IN ('create','delete') OR before->'songId' IS DISTINCT FROM after->'songId'
    OR before->'status' IS DISTINCT FROM after->'status' OR before->'categoryIds' IS DISTINCT FROM after->'categoryIds')
  ),false) AS needed FROM audit_log WHERE id=ANY($1::bigint[])`,
    [ids],
  );
  return result.rows[0].needed;
}

async function evaluate(
  client: PoolClient,
  ids: string[],
  apply: boolean,
  actor: string,
  protectReferences: boolean,
) {
  await client.query(
    apply
      ? "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"
      : "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
  // 收藏和偏好可以在曲库行本身没有变化时写入。涉及关系的批次先等这些写入结束，再取快照，
  // 避免在旧快照里判定「没有引用」后删掉新收藏或留下错挂的偏好。只改曲名等字段用目标行锁即可。
  if (protectReferences)
    await client.query(
      "LOCK TABLE songs,videos,categories,song_categories,user_favorites,user_resource_preferences,reports IN SHARE ROW EXCLUSIVE MODE",
    );
  const history = await relevantHistory(client, ids);
  const selected = new Set(ids);
  const originals = history.filter((row) => selected.has(row.id));
  if (originals.length !== ids.length)
    throw fail(404, "选中的操作日志不存在", "NOT_FOUND");
  if (originals.some((row) => row.action === "revert"))
    throw fail(400, "只能选择原操作，撤回日志用于追溯批次");
  if (apply) {
    // 按固定顺序锁定目标，外键写入也会与删除同一目标的事务协调。
    const targets = originals
      .filter((row) => row.entity === "song" || row.entity === "video")
      .map((row) => row.entity_id);
    for (const table of ["songs", "videos"])
      await client.query(
        `SELECT id FROM ${table} WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE`,
        [targets],
      );
  }
  const facts = await catalogFacts(client, history);
  const conflicts = new Map<string, Conflict>();
  // 如果整批会产生悬空引用，把导致冲突的那一步保留下来，再从原快照推一遍。
  // 每一轮至少确定一个额外的跳过项，后续轮次不会重复选择它。
  let plan = planHistory(
    history,
    selected,
    facts.initial,
    facts.present,
    conflicts,
  );
  for (;;) {
    const blocked = catalogConflicts(plan.records, facts);
    if (!blocked.size) break;
    for (const [key, reason] of blocked) conflicts.set(key, reason);
    plan = planHistory(
      history,
      selected,
      facts.initial,
      facts.present,
      conflicts,
    );
  }
  await explainBlockedAttachments(client, plan.items);
  if (!apply) return { batchId: null, items: plan.items };
  const result = await client.query<{ id: string }>(
    "INSERT INTO audit_revert_batches(actor) VALUES($1) RETURNING id::text",
    [actor],
  );
  const batchId = result.rows[0].id;
  await writeCatalog(client, plan.records, actor, batchId);
  await saveResults(client, batchId, plan.items);
  return { batchId, items: plan.items };
}

/** 默认预览。执行时用新事务重读历史和引用，并将曲库、反向日志与字段结果一同提交。 */
export async function revertBatch(pool: Pool, input: unknown, actor: Actor) {
  requireAuditAdmin(actor);
  if (
    !isRecord(input) ||
    !Array.isArray(input.auditIds) ||
    !input.auditIds.length
  )
    throw fail(400, "请选择要撤回的操作日志");
  if (input.apply !== undefined && typeof input.apply !== "boolean")
    throw fail(400, "apply 必须是布尔值");
  const ids = [...new Set(input.auditIds.map(auditId))];
  const apply = input.apply === true;
  const protectReferences = apply && (await changesReferences(pool, ids));
  for (let attempt = 0; ; attempt++) {
    try {
      const run = apply ? catalogTransaction : transaction;
      return await run(pool, (client) =>
        evaluate(client, ids, apply, actorKey(actor), protectReferences),
      );
    } catch (error) {
      const { code, constraint } = error as {
        code?: string;
        constraint?: string;
      };
      // 两个批次可能同时为同一原字段写成功标记。其他唯一键或外键报错保留原异常。
      const concurrent =
        code === "40001" ||
        code === "40P01" ||
        (code === "23505" && constraint === "audit_revert_applied");
      if (!apply || !concurrent) throw error;
      if (attempt >= 2)
        throw fail(409, "曲库正在被修改，请重新预览后再执行", "STALE");
    }
  }
}
