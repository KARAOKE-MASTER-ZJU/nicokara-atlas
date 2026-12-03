import type { Pool, PoolClient } from "pg";
import type { Actor } from "@/modules/accounts/model.js";
import { acceptTaskSubmission } from "@/infra/jobs/submission.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/accounts/repository.js";
import type { ResourceJob } from "@/modules/resources/queue/model.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as searchRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

export async function createResourceJob(
  pool: Pool,
  trackIds: unknown,
  actor?: Actor | null,
  requestId?: unknown,
) {
  if (
    !Array.isArray(trackIds) ||
    !trackIds.length ||
    trackIds.length > 10000 ||
    trackIds.some((id) => typeof id !== "string")
  )
    throw Object.assign(Error("请选择已保存的歌曲"), { status: 400 });
  const ids = [...new Set<string>(trackIds)];
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "search", intent: ids },
    (client) => submitSearch(client, ids, actor),
    async (client, id) => (await queueRepository.readJob(client, [id])).rows[0],
  );
}

function planSearchSubmission(
  active: ResourceJob[],
  ids: string[],
  actor?: Actor | null,
) {
  // An import reserves its place in the shared queue. A search submitted after it
  // may join later searches, but must not jump ahead of it.
  const barrier = active.findLastIndex(
    (job) => job.job_type && job.job_type !== "search",
  );
  const waiting = active.filter(
    (job, index) =>
      index > barrier &&
      ["queued", "running", "paused"].includes(job.status) &&
      !job.retry_completed &&
      !job.retry_track_ids?.length &&
      (!job.job_type || job.job_type === "search"),
  );
  const occupied = new Set(
    active
      .filter((job) => !waiting.includes(job))
      .flatMap((job) => job.track_ids),
  );
  const tracks = [
    ...new Set([...waiting.flatMap((job) => job.track_ids), ...ids]),
  ].filter((id) => !occupied.has(id));
  const actors: Record<string, Actor | null> = Object.assign(
    Object.create(null),
    ...waiting.map((job) => job.track_actors || {}),
  );
  for (const job of waiting) {
    for (const id of job.track_ids)
      if (!Object.hasOwn(actors, id)) actors[id] = job.actor || null;
  }
  if (actor)
    for (const id of ids) if (!Object.hasOwn(actors, id)) actors[id] = actor;
  return { waiting, tracks, actors };
}

async function submitSearch(
  client: PoolClient,
  ids: string[],
  actor?: Actor | null,
) {
  await queueRepository.lockSubmissions(client);
  const data = await libraryRepository.readLibraryData(client);
  const saved = new Set(data?.tracks.map((track) => track.id));
  if (ids.some((id) => !saved.has(id)))
    throw Object.assign(Error("选中歌曲尚未保存到服务器"), { status: 400 });
  const active = (await searchRepository.activeForMerge(client)).rows;
  const { waiting, tracks, actors } = planSearchSubmission(active, ids, actor);
  let job: ResourceJob;
  if (waiting.length) {
    job = (
      await searchRepository.replaceTracks(client, [
        waiting[0].id,
        JSON.stringify(tracks),
      ])
    ).rows[0];
    for (const extra of waiting.slice(1))
      await searchRepository.cancelMergedJob(client, [extra.id]);
    if (actor)
      await searchRepository.updateTrackActors(client, [
        job.id,
        JSON.stringify(actors),
      ]);
  } else {
    if (!tracks.length) return active[0];
    job = (
      await searchRepository.insertSearch(client, [
        randomUUID(),
        JSON.stringify(tracks),
      ])
    ).rows[0];
    if (actor)
      await searchRepository.updateActorAndTracks(client, [
        job.id,
        JSON.stringify(actor),
        JSON.stringify(actors),
      ]);
  }
  if (actor)
    await recordActivity(client, actor, "search.submit", {
      jobId: job.id,
      trackIds: ids,
    });
  return job;
}
