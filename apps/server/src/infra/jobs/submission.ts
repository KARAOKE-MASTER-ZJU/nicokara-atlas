import { createHash } from "node:crypto";
import { transaction } from "@/infra/db/database.js";
import type { Pool, PoolClient } from "pg";

interface Receipt {
  kind: string;
  fingerprint: string;
  job_id: string;
}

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

const problem = (message: string, status: number) =>
  Object.assign(new Error(message), { status });

interface Submission {
  requestId: unknown;
  actor: { id: string; kind?: string } | null | undefined;
  kind: string;
  intent: unknown;
}
/** 用账号和 requestId 找回已受理的任务。同一编号重提相同内容会拿到原任务，改了内容则返回 409。省略编号时直接提交。 */
export function acceptTaskSubmission<T extends { id: string | number }>(
  pool: Pool,
  { requestId, actor, kind, intent }: Submission,
  submit: (client: PoolClient) => Promise<T>,
  find: (client: PoolClient, id: string) => Promise<T | null | undefined>,
) {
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
    const job = await submit(client);
    await client.query(
      "INSERT INTO task_submissions (actor_kind, actor_id, request_id, kind, fingerprint, job_id) VALUES ($1,$2,$3,$4,$5,$6)",
      [...identity, kind, fingerprint, job.id],
    );
    return job;
  });
}
