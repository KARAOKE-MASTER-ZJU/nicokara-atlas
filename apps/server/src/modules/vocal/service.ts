import type { Pool } from "pg";
import { classifyVocal, vocalPolicy } from "@atlas/shared/rules/vocal";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { Actor } from "@/modules/accounts/model.js";
import { applyChanges } from "@/modules/catalog/changes.js";
import { actorKey, fail, isRecord } from "@/modules/catalog/model.js";
import { OFFLINE_AFTER_SECONDS, createJob } from "@/modules/workers/service.js";

/**
 * 人声检测（docs/redesign.md「人声检测」）：本站挑出「未标注Vocal」的资源建成任务，
 * 有人声权限的工作程序（API Key 的 scopes 含 vocal）领走、下载音频打分（PANNs MobileNetV2）、交回分数，
 * 本站按 packages/shared/src/rules/vocal.ts 的规则判定。
 * 只把「未标注Vocal」换成 On / Off：人或标题已经定了的不动；拿不准的留给人
 */

export const VOCAL_KIND = "vocal";
// 一个任务最多带多少个资源
export const VOCAL_BATCH = 20;
// 下载或推理失败的，隔多久、最多试几次
const RETRY_HOURS = 24;
const MAX_ATTEMPTS = 3;

/**
 * 后台循环每轮调一次：有在线的人声工作程序、没有排队或进行中的人声任务、
 * 也还有没检测过的资源时，建一个任务
 * @returns 新建的任务；不需要建时返回 null
 */
export async function requestVocalJob(db: DatabaseQuery) {
  const online = await db.query(
    `SELECT 1 FROM api_keys WHERE revoked_at IS NULL AND $1=ANY(capabilities)
      AND last_seen_at > now()-$2::int*interval '1 second' LIMIT 1`,
    [VOCAL_KIND, OFFLINE_AFTER_SECONDS],
  );
  if (!online.rows.length) return null;
  const busy = await db.query(
    "SELECT 1 FROM worker_jobs WHERE kind=$1 AND status IN ('queued','running') LIMIT 1",
    [VOCAL_KIND],
  );
  if (busy.rows.length) return null;
  const videos = (
    await db.query<{ id: string; bvid: string; page: number }>(
      `SELECT v.id,v.bvid,v.page FROM videos v
        JOIN video_tags t ON t.video_id=v.id AND t.tag_id='vocal-unmarked'
        LEFT JOIN vocal_checks c ON c.video_id=v.id
        WHERE v.available AND v.review<>'rejected'
          AND (v.duration_sec IS NULL OR v.duration_sec BETWEEN $1 AND $2)
          AND (c.video_id IS NULL OR (c.result='failed' AND c.attempts<$3
            AND c.checked_at < now()-$4::int*interval '1 hour'))
        ORDER BY v.created_at,v.id LIMIT $5`,
      [
        vocalPolicy.minDuration,
        vocalPolicy.maxDuration,
        MAX_ATTEMPTS,
        RETRY_HOURS,
        VOCAL_BATCH,
      ],
    )
  ).rows;
  if (!videos.length) return null;
  const { job } = await createJob(
    db,
    {
      kind: VOCAL_KIND,
      label: "人声检测 " + videos.length + " 个资源",
      params: {
        videos: videos.map((video) => ({
          ...video,
          url:
            "https://www.bilibili.com/video/" +
            video.bvid +
            "/" +
            (video.page > 1 ? "?p=" + video.page : ""),
        })),
        // 工作程序按这几项计算分数，判定在本站；model 不一致的工作程序会拒绝执行
        policy: {
          model: vocalPolicy.model,
          sampleRate: vocalPolicy.sampleRate,
          windowSeconds: vocalPolicy.windowSeconds,
          activeRmsDb: vocalPolicy.activeRmsDb,
          singingThreshold: vocalPolicy.singingThreshold,
        },
      },
    },
    "system:vocal",
  );
  return job;
}

const finite = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * 工作程序交回一批检测结果：{ jobId, results: [{ videoId, mean?, coverage?, durationSec?, error? }] }
 * 只收这个 Key 正在执行的人声任务里的资源；判定后把「未标注Vocal」换成 On / Off
 * @returns 每条的处理：on / off / review / failed / skipped（人已经改过）
 */
export async function receiveVocalResults(
  pool: Pool,
  input: unknown,
  actor: Actor,
) {
  if (actor.kind !== "key" || !(actor.scopes ?? []).includes(VOCAL_KIND))
    throw fail(403, "这个 API Key 不能交人声检测结果", "SCOPE_FORBIDDEN");
  if (
    !isRecord(input) ||
    typeof input.jobId !== "string" ||
    !Array.isArray(input.results)
  )
    throw fail(400, "结果格式不正确");
  const job = (
    await pool.query<{ params: { videos?: { id: string }[] } }>(
      `SELECT params FROM worker_jobs WHERE id=$1::bigint AND kind=$2
        AND status='running' AND worker=$3`,
      [
        /^\d{1,18}$/.test(input.jobId) ? input.jobId : "0",
        VOCAL_KIND,
        actor.id,
      ],
    )
  ).rows[0];
  if (!job) throw fail(409, "这个任务已经不归你执行了", "JOB_LOST");
  const allowed = new Set((job.params.videos ?? []).map((video) => video.id));
  const outcomes: { videoId: string; outcome: string }[] = [];
  for (const item of input.results.slice(0, VOCAL_BATCH)) {
    if (!isRecord(item) || typeof item.videoId !== "string") continue;
    const videoId = item.videoId;
    if (!allowed.has(videoId)) {
      outcomes.push({ videoId, outcome: "skipped" });
      continue;
    }
    const error =
      typeof item.error === "string" && item.error.trim()
        ? item.error.trim().slice(0, 500)
        : null;
    const mean = finite(item.mean),
      coverage = finite(item.coverage);
    const label = error
      ? "failed"
      : classifyVocal(mean, finite(item.durationSec));
    await pool.query(
      `INSERT INTO vocal_checks(video_id,result,mean,coverage,error,worker,model) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (video_id) DO UPDATE SET result=$2,mean=$3,coverage=$4,error=$5,worker=$6,model=$7,
          attempts=vocal_checks.attempts+1,checked_at=now()`,
      [
        videoId,
        label,
        mean,
        coverage,
        error,
        actorKey(actor),
        vocalPolicy.model,
      ],
    );
    outcomes.push({
      videoId,
      outcome:
        label === "on" || label === "off"
          ? await relabel(pool, videoId, label, actor)
          : label,
    });
  }
  return { outcomes };
}

/** 把「未标注Vocal」换成 On / Off；这期间人已经改过人声的不动 */
async function relabel(
  pool: Pool,
  videoId: string,
  label: "on" | "off",
  actor: Actor,
) {
  const current = (
    await pool.query<{ updated_at: string; tag_ids: string[] }>(
      `SELECT to_json(updated_at)#>>'{}' AS updated_at,
        coalesce((SELECT array_agg(tag_id) FROM video_tags WHERE video_id=videos.id),'{}') AS tag_ids
        FROM videos WHERE id=$1`,
      [videoId],
    )
  ).rows[0];
  if (
    !current ||
    !current.tag_ids.includes("vocal-unmarked") ||
    current.tag_ids.some((tag) => tag === "on" || tag === "off")
  )
    return "skipped";
  try {
    await applyChanges(
      pool,
      [
        {
          type: "video.update",
          id: videoId,
          expected: current.updated_at,
          data: {
            tagIds: [
              ...current.tag_ids.filter((tag) => tag !== "vocal-unmarked"),
              label,
            ],
          },
        },
      ],
      actor,
    );
    return label;
  } catch (cause) {
    // 读完之后正好有人改了它：以人为准
    if ((cause as { code?: string }).code === "STALE") return "skipped";
    throw cause;
  }
}
