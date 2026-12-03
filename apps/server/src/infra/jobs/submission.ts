import { createHash } from "node:crypto";
import { transaction } from "@/infra/db/database.js";
import type { Pool, PoolClient } from "pg";

// 已记录的任务提交回执
interface Receipt {
  kind: string;
  fingerprint: string;
  job_id: string;
}

// 任务幂等提交回执表结构（按操作者与 request_id 唯一约束）
export const taskSubmissionSchema = `
CREATE TABLE IF NOT EXISTS task_submissions (
 actor_kind text NOT NULL,
 actor_id text NOT NULL,
 request_id text NOT NULL,
 kind text NOT NULL,
 fingerprint text NOT NULL,
 job_id text NOT NULL,
 PRIMARY KEY (actor_kind, actor_id, request_id)
);`;

/**
 * 构造附带 HTTP 状态码的业务错误对象
 * @param message 错误提示信息
 * @param status HTTP 状态码
 * @returns 带 status 属性的 Error 实例
 */
const problem = (message: string, status: number) =>
  Object.assign(new Error(message), { status });

// 幂等提交参数
interface Submission {
  requestId: unknown; // 客户端生成的幂等请求 ID（可选）
  actor: { id: string; kind?: string } | null | undefined; // 提交任务的操作者
  kind: string; // 任务类型标识
  intent: unknown; // 用于生成请求指纹的业务载荷
}

/**
 * 按账号与 requestId 幂等受理任务提交：同内容重试返回原任务，内容冲突返回 409，省略 requestId 时直接创建
 * @param pool 数据库连接池
 * @param submission 本次提交的身份、请求 ID、任务类型与意图载荷
 * @param submit 首次受理时在事务内创建任务的回调
 * @param find 命中已有回执时按任务 ID 查回原任务的回调
 * @returns 新建或复用的任务对象
 */
export function acceptTaskSubmission<T extends { id: string | number }>(
  pool: Pool,
  { requestId, actor, kind, intent }: Submission,
  submit: (client: PoolClient) => Promise<T>,
  find: (client: PoolClient, id: string) => Promise<T | null | undefined>,
) {
  // 未传 requestId 时跳过幂等表，直接开事务提交
  if (requestId === undefined) return transaction(pool, submit);
  if (
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9_-]{16,100}$/.test(requestId)
  )
    throw problem("任务请求 ID 无效", 400);
  if (!actor?.id) throw problem("请先登录", 401);
  const identity: [string, string, string] = [
    actor.kind || "user",
    actor.id,
    requestId,
  ];
  // 计算业务意图摘要，用于识别同一 requestId 是否被复用到不同任务内容
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(intent))
    .digest("hex");
  return transaction(pool, async (client) => {
    // 先锁住这次请求的回执，再改队列。即使新提交合并进了已有任务，同时到达的重试也能读回同一个任务 ID。
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [JSON.stringify(identity)],
    );
    const receipt = await client.query<Receipt>(
      "SELECT kind, fingerprint, job_id FROM task_submissions WHERE actor_kind=$1 AND actor_id=$2 AND request_id=$3",
      identity,
    );
    const existing = receipt.rows[0];
    if (existing) {
      if (existing.kind !== kind || existing.fingerprint !== fingerprint)
        throw problem("该请求 ID 已用于其他任务", 409);
      const job = await find(client, existing.job_id);
      if (!job) throw problem("该请求已受理，原任务已清理", 409);
      return job;
    }
    // 首次提交：创建任务并写入幂等回执
    const job = await submit(client);
    await client.query(
      "INSERT INTO task_submissions (actor_kind, actor_id, request_id, kind, fingerprint, job_id) VALUES ($1,$2,$3,$4,$5,$6)",
      [...identity, kind, fingerprint, job.id],
    );
    return job;
  });
}
