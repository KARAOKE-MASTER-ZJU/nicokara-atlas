import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { queuedFullSql } from "@/modules/subscriptions/settings.js";

export type RunKind = "subscription" | "availability" | "submission" | "job";
export type RunProgress = Record<string, number | boolean>;

// 一条记录最多挂这么多个资源；更多的只计数
const MAX_VIDEO_IDS = 500;
// 同一个人这么久之内连续的手动添加合并成一条（网页一次最多提交 5 个链接，会分好几次请求）
const MERGE_SUBMISSIONS = "2 minutes";
const KEEP = "90 days";

/** 开始一条运行记录，顺带清掉超过保留期的旧记录 */
export async function startRun(
  db: DatabaseQuery,
  kind: RunKind,
  label: string,
  subject: string | null = null,
  progress: RunProgress = {},
) {
  await db.query(
    `DELETE FROM task_runs WHERE finished_at < now()-interval '${KEEP}'`,
  );
  const result = await db.query<{ id: string }>(
    `INSERT INTO task_runs(kind,subject,label,progress) VALUES($1,$2,$3,$4)
      RETURNING id::text`,
    [kind, subject, label, JSON.stringify(progress)],
  );
  return result.rows[0]!.id;
}

/** 更新进度，并追加本次涉及的资源 */
export async function updateRun(
  db: DatabaseQuery,
  id: string,
  progress: RunProgress,
  videoIds: readonly string[] = [],
) {
  await db.query(
    `UPDATE task_runs SET progress=$2,updated_at=now(),
      video_ids=(video_ids || $3::text[])[1:${MAX_VIDEO_IDS}] WHERE id=$1::bigint`,
    [id, JSON.stringify(progress), videoIds],
  );
}

/** 丢弃受限后没有取得进度的这次运行记录。 */
export async function deleteRun(db: DatabaseQuery, id: string) {
  await db.query("DELETE FROM task_runs WHERE id=$1::bigint", [id]);
}

/** 结束一条运行记录，手动停止和运行失败分别显示。 */
export async function finishRun(
  db: DatabaseQuery,
  id: string,
  progress: RunProgress,
  error: string | null = null,
  videoIds: readonly string[] = [],
  stopped = false,
) {
  await updateRun(db, id, progress, videoIds);
  await db.query(
    `UPDATE task_runs SET status=$2,error=$3,finished_at=now() WHERE id=$1::bigint`,
    [id, stopped ? "stopped" : error ? "failed" : "done", error],
  );
}

/**
 * 可写实例启动时结束中断的扫描记录，将仍启用的订阅重新排队，保留已有游标。
 * 失效检查跨多轮延续，外部工作程序的任务由各自的进程继续执行。
 */
export async function closeInterruptedRuns(db: DatabaseQuery) {
  await db.query(
    `UPDATE task_runs SET status='failed',error='服务重启，扫描中断',finished_at=now()
      WHERE status='running' AND kind NOT IN ('availability','job');
     UPDATE subscriptions SET running_since=NULL,queued=enabled,queued_full=${queuedFullSql}
       WHERE running_since IS NOT NULL`,
  );
}

/**
 * 记一次手动添加的结果；同一个人刚添加过的合并进上一条
 */
export async function recordSubmission(
  db: DatabaseQuery,
  actor: Actor,
  results: readonly { status: string; id?: string }[],
  reviewing: number,
) {
  const count = (status: string) =>
    results.filter((r) => r.status === status).length;
  const progress = {
    created: count("created"),
    reviewing,
    known: count("exists"),
    excluded: count("rejected"),
    failed: count("failed"),
  };
  const created = results.flatMap((r) =>
    r.status === "created" && r.id ? [r.id] : [],
  );
  const merged = await db.query(
    `UPDATE task_runs SET
        progress=jsonb_build_object(
          'created',(progress->>'created')::int+$2,
          'reviewing',(progress->>'reviewing')::int+$7,
          'known',(progress->>'known')::int+$3,
          'excluded',(progress->>'excluded')::int+$4,
          'failed',(progress->>'failed')::int+$5),
        video_ids=(video_ids || $6::text[])[1:${MAX_VIDEO_IDS}],
        updated_at=now(),finished_at=now()
      WHERE id=(SELECT id FROM task_runs WHERE kind='submission' AND subject=$1
        AND progress ? 'reviewing' AND finished_at > now()-interval '${MERGE_SUBMISSIONS}'
        ORDER BY finished_at DESC LIMIT 1)`,
    [
      actor.id,
      progress.created,
      progress.known,
      progress.excluded,
      progress.failed,
      created,
      progress.reviewing,
    ],
  );
  if (merged.rowCount) return;
  const id = await startRun(db, "submission", actor.username, actor.id);
  await finishRun(db, id, progress, null, created);
}
