import { randomUUID } from "node:crypto";
import { abortableSleep } from "@atlas/bilibili";
import type { SearchIo, SearchQuery, SearchResult } from "@atlas/bilibili";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../../db/database.js";
import { recordActivity } from "../accounts/repository.js";
import { saveHistorySnapshot } from "../library/history.js";
import { validateLibrary } from "../library/model.js";
import type { LibraryData } from "../library/model.js";
import * as libraryRepository from "../library/task-repository.js";
import { runImportJob } from "./import-runner.js";
import { saveResourceReview } from "./import-service.js";
import type {
  ImportJob,
  JobFailure,
  ResourceCandidates,
  ResourceJob,
} from "./model.js";
import * as searchRepository from "./search-repository.js";
import { bilibili, searchBilibili } from "./search-runtime.js";
import { appendSearchResources } from "./search-service.js";

async function persistSearchAttribution(
  client: PoolClient,
  job: ResourceJob,
  merged: ReturnType<typeof appendSearchResources>,
) {
  if (!Object.values(merged.counts).some(Boolean)) return;
  let pending = 0;
  for (const { item, entry } of merged.reviews)
    pending += await saveResourceReview(client, job.id, item, entry);
  await searchRepository.writeAttribution(client, [
    job.id,
    pending,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(merged.counts).map(([key, value]) => [
          key,
          (Number(job.attribution_counts?.[key]) || 0) + value,
        ]),
      ),
    ),
  ]);
}

async function prepareSearchAttribution(
  client: PoolClient,
  library: LibraryData,
  trackId: string,
  items: ResourceCandidates,
) {
  const identities = [
    ...new Set(
      items.flatMap((item) =>
        (item.parts || []).map(
          (part) => `${item.bvid}#${Number(part.page) || 1}`,
        ),
      ),
    ),
  ];
  const reviews = identities.length
    ? (await searchRepository.reviewedResourceIds(client, [identities])).rows
    : [];
  return appendSearchResources(library, trackId, items, {
    reviewedIds: new Set(reviews.map((r) => r.id)),
  });
}

export const SKIPPED_SONG_PAUSE_MS = 10 * 60 * 1000;
export function skippedSongPauseUntil(
  job: ResourceJob,
  index: number,
  now = Date.now(),
) {
  const failed = new Set<string | undefined>(
    (job.failures || []).map((f) => f.trackId),
  );
  failed.add(job.track_ids[index]);
  let consecutive = 0;
  for (let i = index; i >= 0 && failed.has(job.track_ids[i]); i--)
    consecutive++;
  return consecutive > 0 && consecutive % 5 === 0
    ? new Date(now + SKIPPED_SONG_PAUSE_MS).toISOString()
    : null;
}
export function automaticPauseExpired(job: ResourceJob, now = Date.now()) {
  return (
    job.status === "paused" &&
    job.retry_not_before != null &&
    new Date(job.retry_not_before).getTime() <= now
  );
}
export function nextResourceStep(job: ResourceJob) {
  if (job.completed < job.track_ids.length)
    return {
      trackId: job.track_ids[job.completed],
      index: job.completed,
      retry: false,
    };
  return null;
}
export function setSearchRetryTag(
  data: LibraryData,
  trackId: string,
  pending: boolean,
) {
  const track = data.tracks.find((t) => t.id === trackId);
  if (!track) return false;
  const id = "pending-resource-search";
  if (pending) {
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name: "待重新搜索",
        scope: "track",
        category: "收录状态",
      });
    if ((track.tagIds || []).includes(id)) return false;
    track.tagIds = [...(track.tagIds || []), id];
  } else {
    if (!(track.tagIds || []).includes(id)) return false;
    track.tagIds = track.tagIds.filter((t) => t !== id);
  }
  return true;
}
export const RESOURCE_SEARCH_MAX_ATTEMPTS = 3;
export async function searchResources(
  input: SearchQuery & { signal: AbortSignal },
  context: Omit<SearchIo, "cache">,
  { wait = abortableSleep } = {},
) {
  let partialResult: SearchResult | undefined;
  for (let attempt = 1; attempt <= RESOURCE_SEARCH_MAX_ATTEMPTS; attempt++) {
    input.signal.throwIfAborted();
    try {
      const { status, body: result } = await searchBilibili(input, context);
      input.signal.throwIfAborted();
      if (status !== 200 || !result.success)
        throw Object.assign(new Error(result.message || "搜索失败"), {
          retryable: status >= 500 || status === 429 || !!result.searchRejected,
        });
      if (result.incomplete) {
        partialResult = result;
        throw Object.assign(new Error("部分视频目录获取失败，将重试当前歌曲"), {
          retryable: true,
        });
      }
      return result;
    } catch (cause) {
      const error = cause as JobFailure;
      input.signal.throwIfAborted();
      error.attempts = attempt;
      if (partialResult) error.partialResult = partialResult;
      if (error.retryable === false || attempt === RESOURCE_SEARCH_MAX_ATTEMPTS)
        throw error;
      await wait(attempt * 5000, input.signal);
    }
  }
}

export function startResourceJobRunner(
  pool: Pool,
  { now = Date.now, tickIntervalMs = 3000, wait = abortableSleep } = {},
) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    let lease: PoolClient | undefined;
    try {
      lease = await pool.connect();
      if (!(await searchRepository.tryRunnerLock(lease)).rows[0].locked) return;
      let job = (
        await searchRepository.readNextJob(lease, [
          new Date(now()).toISOString(),
        ])
      ).rows[0];
      if (!job) return;
      if (job.status === "paused") {
        if (!automaticPauseExpired(job, now())) return;
        const resumed = await searchRepository.resumeDueJob(lease, [
          job.id,
          new Date(now()).toISOString(),
        ]);
        if (!resumed.rows.length) return;
      }
      const claimed = await searchRepository.markRunning(lease, [job.id]);
      if (!claimed.rows.length) return;
      if (job.job_type !== "import") await bilibili.policy.resetFailures();
      while (true) {
        job = (await searchRepository.readJob(pool, [job.id])).rows[0];
        if (job.status !== "running") return;
        if (job.job_type === "import") {
          await runImportJob(pool, job as ImportJob, { now, wait });
          return;
        }
        const step = nextResourceStep(job);
        if (!step) break;
        const { trackId, index: i, retry } = step;
        const stepStarted = now();
        const controller = new AbortController();
        const songStarted = Date.now();
        let checking = false;
        const checkCancellation = async () => {
          if (checking) return;
          checking = true;
          try {
            const state = (await searchRepository.readStatus(pool, [job.id]))
              .rows[0];
            if (state?.status !== "running") controller.abort();
          } catch (error) {
            controller.abort(error);
          } finally {
            checking = false;
          }
        };
        await checkCancellation();
        if (controller.signal.aborted) return;
        const monitor = setInterval(() => void checkCancellation(), 1000);

        try {
          const current = (await libraryRepository.readTaskLibrary(pool))
            .rows[0].data;
          const track = current.tracks.find((t) => t.id === trackId);
          if (!track) throw new Error("歌曲已删除");

          const started = await searchRepository.setRunningTitle(pool, [
            job.id,
            track.title,
          ]);
          if (!started.rows.length) return;
          const result = (await searchResources(
            { keyword: track.title, signal: controller.signal },
            {
              waitUntil(p) {
                p.catch(() => {});
              },
            },
            { wait },
          ))!;
          await transaction(pool, async (client) => {
            const state = (await searchRepository.lockStatus(client, [job.id]))
              .rows[0];
            if (state?.status !== "running") return;
            await searchRepository.addElapsed(client, [
              job.id,
              Math.max(0, (now() - stepStarted) / 1000),
            ]);
            const row = (await libraryRepository.lockTaskLibrary(client))
              .rows[0];
            const merged = await prepareSearchAttribution(
              client,
              row.data,
              trackId,
              result.items || [],
            );
            await persistSearchAttribution(client, job, merged);
            const visited = new Set(
              job.track_ids.slice(0, retry ? job.completed : i + 1),
            );
            const resourceVersionIds = new Set(
              merged.data.videos.map((v) => v.songVersionId),
            );
            const resourceTrackIds = [
              ...new Set(
                merged.data.versions
                  .filter(
                    (v) =>
                      visited.has(v.trackId) && resourceVersionIds.has(v.id),
                  )
                  .map((v) => v.trackId),
              ),
            ];
            await searchRepository.setResourceTrackIds(client, [
              job.id,
              JSON.stringify(resourceTrackIds),
            ]);
            const clearedRetryTag = setSearchRetryTag(
              merged.data,
              trackId,
              false,
            );
            if (merged.added || clearedRetryTag) {
              await saveHistorySnapshot(client, row.version, row.data, {
                background: true,
              });
              const version = randomUUID();
              await libraryRepository.writeTaskLibrary(client, [
                merged.data,
                version,
              ]);
              await recordActivity(
                client,
                Object.hasOwn(job.track_actors || {}, trackId)
                  ? job.track_actors[trackId]
                  : job.actor,
                "search.import",
                { jobId: job.id, trackId, version, added: merged.added },
              );
            }
            if (retry)
              await searchRepository.completeRetryStep(client, [
                job.id,
                i + 1,
                merged.added,
                trackId,
              ]);
            else
              await searchRepository.completeSearchStep(client, [
                job.id,
                i + 1,
                merged.added,
                trackId,
              ]);
          });
        } catch (cause) {
          const error = cause as JobFailure;
          if (controller.signal.aborted) return;
          await transaction(pool, async (client) => {
            const state = (await searchRepository.lockStatus(client, [job.id]))
              .rows[0];
            if (state?.status !== "running") return;
            const row = (await libraryRepository.lockTaskLibrary(client))
              .rows[0];
            const partial = error.partialResult
              ? await prepareSearchAttribution(
                  client,
                  row.data,
                  trackId,
                  error.partialResult.items || [],
                )
              : null;
            const data = partial?.data || structuredClone(row.data);
            if (partial) {
              await persistSearchAttribution(client, job, partial);
              await searchRepository.addSearchResources(client, [
                job.id,
                partial.added,
              ]);
            }
            const retryTagChanged = setSearchRetryTag(data, trackId, true);
            if (partial?.added || retryTagChanged) {
              validateLibrary(data);
              await saveHistorySnapshot(client, row.version, row.data, {
                background: true,
              });
              const version = randomUUID();
              await libraryRepository.writeTaskLibrary(client, [data, version]);
              if (partial?.added)
                await recordActivity(
                  client,
                  Object.hasOwn(job.track_actors || {}, trackId)
                    ? job.track_actors[trackId]
                    : job.actor,
                  "search.import",
                  {
                    jobId: job.id,
                    trackId,
                    version,
                    added: partial.added,
                    partial: true,
                  },
                );
            }
            const retryCurrent =
              error.attempts! >= RESOURCE_SEARCH_MAX_ATTEMPTS;
            const pauseUntil = retryCurrent
              ? new Date(now() + SKIPPED_SONG_PAUSE_MS).toISOString()
              : skippedSongPauseUntil(job, i, now());
            await searchRepository.recordSearchFailure(client, [
              job.id,
              retryCurrent ? i : i + 1,
              trackId,
              JSON.stringify([
                {
                  trackId,
                  message: error.message,
                  attempts: error.attempts || 1,
                },
              ]),
              pauseUntil,
            ]);
            if (pauseUntil)
              console.info(
                "Resource search auto-pause:",
                JSON.stringify({
                  jobId: job.id,
                  resumeAt: pauseUntil,
                  reason: retryCurrent
                    ? "current-song-retry-exhausted"
                    : "five-consecutive-skipped-songs",
                }),
              );
          });
        } finally {
          clearInterval(monitor);
          console.info(
            "Resource song:",
            JSON.stringify({
              jobId: job.id,
              trackId,
              elapsedMs: Date.now() - songStarted,
              interrupted: controller.signal.aborted,
            }),
          );
        }
      }
      await searchRepository.completeJobIfDone(pool, [job.id]);
    } catch (error) {
      console.error("Resource job runner:", (error as Error).message);
    } finally {
      if (lease) {
        try {
          await searchRepository.releaseRunnerLock(lease);
        } finally {
          lease.release();
        }
      }
      busy = false;
    }
  };
  const timer = setInterval(tick, tickIntervalMs);
  timer.unref();
  void tick();
  return timer;
}
