import {createHash} from 'node:crypto';
import {transaction} from '../db/database.mjs';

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

const problem = (message, status) => Object.assign(new Error(message), {status});

export function acceptTaskSubmission(pool, {requestId, actor, kind, intent}, submit, find) {
  if (requestId === undefined) return transaction(pool, submit);
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestId)) throw problem('任务请求 ID 无效', 400);
  if (!actor?.id) throw problem('请先登录', 401);
  const identity = [actor.kind || 'user', actor.id, requestId];
  const fingerprint = createHash('sha256').update(JSON.stringify(intent)).digest('hex');
  return transaction(pool, async client => {
    // The receipt and the queue changes commit together, including submissions that merge into existing jobs.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(identity)]);
    const existing = (await client.query(
      'SELECT kind, fingerprint, job_id FROM task_submissions WHERE actor_kind=$1 AND actor_id=$2 AND request_id=$3', identity,
    )).rows[0];
    if (existing) {
      if (existing.kind !== kind || existing.fingerprint !== fingerprint) throw problem('该请求 ID 已用于其他任务', 409);
      const job = await find(client, existing.job_id);
      if (!job) throw problem('该请求已受理，原任务已清理', 409);
      return job;
    }
    const job = await submit(client);
    await client.query(
      'INSERT INTO task_submissions (actor_kind, actor_id, request_id, kind, fingerprint, job_id) VALUES ($1,$2,$3,$4,$5,$6)',
      [...identity, kind, fingerprint, job.id],
    );
    return job;
  });
}
