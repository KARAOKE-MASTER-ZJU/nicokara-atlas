import * as repository from "./repository.js";
import { createHash } from "node:crypto";
import { transaction } from "../../db/database.js";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../accounts/model.js";

export { taskSubmissionSchema } from "./repository.js";

const problem = (message: string, status: number) =>
  Object.assign(new Error(message), { status });

interface Submission {
  requestId: unknown;
  actor: Actor | null | undefined;
  kind: string;
  intent: unknown;
}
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
    // The receipt and the queue changes commit together, including submissions that merge into existing jobs.
    await repository.lockReceipt(client, [JSON.stringify(identity)]);
    const existing = (await repository.readReceipt(client, [...identity]))
      .rows[0];
    if (existing) {
      if (existing.kind !== kind || existing.fingerprint !== fingerprint)
        throw problem("该请求 ID 已用于其他任务", 409);
      const job = await find(client, existing.job_id);
      if (!job) throw problem("该请求已受理，原任务已清理", 409);
      return job;
    }
    const job = await submit(client);
    await repository.insertReceipt(client, [
      ...identity,
      kind,
      fingerprint,
      job.id,
    ]);
    return job;
  });
}
