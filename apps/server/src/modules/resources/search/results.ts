import type { LibraryData, LibraryRow } from "@/modules/library/model.js";
import type { Pool, PoolClient } from "pg";
import { transaction } from "@/infra/db/database.js";
import { validateLibrary } from "@/modules/library/model.js";
import { recordActivity } from "@/modules/accounts/repository.js";
import type {
  JobFailure,
  ResourceJob,
} from "@/modules/resources/queue/model.js";
import type { ResourceCandidates } from "./attribution.js";
import { saveResourceReview } from "@/modules/resources/imports/reviews.js";
import { appendSearchResources } from "./attribution.js";
import { RESOURCE_SEARCH_MAX_ATTEMPTS } from "./lookup.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as searchRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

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

export interface SearchStep {
  trackId: string;
  index: number;
}

function visitedTracksWithResources(data: LibraryData, visited: Set<string>) {
  const usedVersions = new Set(data.videos.map((video) => video.songVersionId));
  return [
    ...new Set(
      data.versions
        .filter(
          (version) =>
            visited.has(version.trackId) && usedVersions.has(version.id),
        )
        .map((version) => version.trackId),
    ),
  ];
}

async function saveSearchLibrary(
  client: PoolClient,
  row: LibraryRow,
  data: LibraryData,
  job: ResourceJob,
  trackId: string,
  added: number,
  partial: boolean,
) {
  const version = await libraryRepository.replaceLockedLibrary(
    client,
    row,
    data,
  );
  // A failure that only marks a track for retry has not imported any resources.
  if (partial && !added) return;
  const actor = Object.hasOwn(job.track_actors || {}, trackId)
    ? job.track_actors[trackId]
    : job.actor;
  await recordActivity(client, actor, "search.import", {
    jobId: job.id,
    trackId,
    version,
    added,
    ...(partial ? { partial: true } : {}),
  });
}

export async function saveSearchSuccess(
  pool: Pool,
  job: ResourceJob,
  { trackId, index }: SearchStep,
  items: ResourceCandidates,
  elapsed: () => number,
) {
  await transaction(pool, async (client) => {
    // Pause/cancel and search results compete for the job row. Take it before
    // the library so that resources and their cursor either commit together or neither does.
    const state = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (state?.status !== "running") return;
    await searchRepository.addElapsed(client, [job.id, elapsed()]);
    const row = await libraryRepository.requireLockedLibrary(client);
    const merged = await prepareSearchAttribution(
      client,
      row.data,
      trackId,
      items,
    );
    await persistSearchAttribution(client, job, merged);
    const visited = new Set(job.track_ids.slice(0, index + 1));
    await searchRepository.setResourceTrackIds(client, [
      job.id,
      JSON.stringify(visitedTracksWithResources(merged.data, visited)),
    ]);
    const cleared = setSearchRetryTag(merged.data, trackId, false);
    if (merged.added || cleared)
      await saveSearchLibrary(
        client,
        row,
        merged.data,
        job,
        trackId,
        merged.added,
        false,
      );
    await searchRepository.completeSearchStep(client, [
      job.id,
      index + 1,
      merged.added,
      trackId,
    ]);
  });
}

async function recordFailure(
  client: PoolClient,
  job: ResourceJob,
  step: SearchStep,
  error: JobFailure,
  now: () => number,
) {
  const retryCurrent = (error.attempts ?? 0) >= RESOURCE_SEARCH_MAX_ATTEMPTS;
  const pauseUntil = retryCurrent
    ? new Date(now() + SKIPPED_SONG_PAUSE_MS).toISOString()
    : skippedSongPauseUntil(job, step.index, now());
  await searchRepository.recordSearchFailure(client, [
    job.id,
    retryCurrent ? step.index : step.index + 1,
    step.trackId,
    JSON.stringify([
      {
        trackId: step.trackId,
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
}

export async function saveSearchFailure(
  pool: Pool,
  job: ResourceJob,
  step: SearchStep,
  error: JobFailure,
  now: () => number,
) {
  await transaction(pool, async (client) => {
    const state = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (state?.status !== "running") return;
    const row = await libraryRepository.requireLockedLibrary(client);
    const partial = error.partialResult
      ? await prepareSearchAttribution(
          client,
          row.data,
          step.trackId,
          error.partialResult.items || [],
        )
      : null;
    const data = partial?.data ?? structuredClone(row.data);
    if (partial) {
      await persistSearchAttribution(client, job, partial);
      await searchRepository.addSearchResources(client, [
        job.id,
        partial.added,
      ]);
    }
    const marked = setSearchRetryTag(data, step.trackId, true);
    if (partial?.added || marked) {
      validateLibrary(data);
      await saveSearchLibrary(
        client,
        row,
        data,
        job,
        step.trackId,
        partial?.added ?? 0,
        true,
      );
    }
    await recordFailure(client, job, step, error, now);
  });
}
