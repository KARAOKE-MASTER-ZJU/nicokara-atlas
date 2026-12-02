import type { Pool } from "pg";
import type { DetailedVideo } from "@atlas/bilibili";
import type { Actor } from "../accounts/model.js";
import type { LibraryData, LibraryVideo } from "../../modules/library/model.js";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { Attribution, ResourceCandidates } from "./model.js";
import * as searchRepository from "./search-repository.js";
import * as libraryRepository from "../../modules/library/repository.js";
import { acceptTaskSubmission } from "../../infra/jobs/submission.js";
import { randomUUID } from "node:crypto";
import { bilibili } from "../../infra/bilibili/runtime.js";
import { validateLibrary } from "../../modules/library/model.js";
import { enforceRecordingStatus } from "../../modules/library/tags.js";
import {
  prepareAssignedResourceParts,
  planSourceImport,
  tagNewResources,
} from "@atlas/shared/rules/new-resource-rules";
import { enforceUploaderTags } from "../../modules/library/tags.js";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { recordActivity } from "../accounts/repository.js";

export { resourceJobSchema } from "./search-repository.js";

export function appendSearchResources(
  library: LibraryData,
  trackId: string,
  items: ResourceCandidates,
  { reviewedIds = new Set<string>() } = {},
) {
  const data = structuredClone(library),
    track = data.tracks.find((t) => t.id === trackId);
  if (!track) throw new Error("歌曲已删除，跳过");
  if (!data.versions.some((v) => v.trackId === trackId))
    throw new Error("没有明确原唱，跳过");
  let count = 0;
  const reviews: Attribution[] = [],
    counts = {
      added: 0,
      duplicate: 0,
      noName: 0,
      ambiguous: 0,
      metadataFailure: 0,
      unrelated: 0,
    };
  const trackVersionIds = new Set(
    data.versions.filter((v) => v.trackId === trackId).map((v) => v.id),
  );
  const existingUrls = new Set(
    data.videos
      .filter((v) => trackVersionIds.has(v.songVersionId))
      .map((v) => resourceIdentity(v.url)),
  );
  for (const item of items) {
    if (item.metadataComplete === false || !item.parts?.length) {
      counts.metadataFailure++;
      continue;
    }
    const sourcePlan = planSourceImport(
      data.tracks,
      item,
      data.versions,
    ).filter(
      (entry) =>
        !reviewedIds.has(`${item.bvid}#${Number(entry.part.page) || 1}`),
    );
    for (const entry of sourcePlan) {
      if (entry.status === "review" && entry.candidateIds.includes(trackId)) {
        const identity = `${item.bvid}#${Number(entry.part.page) || 1}`;
        if (!data.videos.some((v) => resourceIdentity(v.url) === identity)) {
          reviews.push({ item: item as DetailedVideo, entry });
          counts.ambiguous++;
        }
      } else if (entry.status === "unmatched") counts.noName++;
      else if (entry.trackId && entry.trackId !== trackId) counts.unrelated++;
    }
    const parts = prepareAssignedResourceParts(
      trackId,
      item,
      sourcePlan,
    ).filter((p) => {
      if (existingUrls.has(resourceIdentity(p.url))) {
        counts.duplicate++;
        return false;
      }
      return true;
    });
    const multi = item.parts?.length > 1;
    const added: LibraryVideo[] = parts.map((p) => ({
      id: `video-background-${randomUUID()}`,
      songVersionId: p.versionId!,
      title: item.title + (multi ? ` / ${p.part || "P" + p.page}` : ""),
      sourceTitle: item.title,
      sourcePartTitle: p.part || "",
      sourceTags: p.sourceTags,
      url: p.url,
      platform: "Bilibili",
      duration: p.duration || (multi ? "" : item.duration) || "",
      tagIds: [],
      note: "",
      uploader: item.author || "",
      uploaderId: /^[1-9][0-9]*$/.test(String(item.uploaderId ?? ""))
        ? String(item.uploaderId)
        : null,
      priority: Number(item.videoWeight) || 0,
      weightMetadata: item.weightMetadata,
      available: true,
      reviewEligible: true,
    }));
    tagNewResources(added, data.videos, [
      track.title,
      ...(track.aliases || []),
    ]);
    for (const video of added) {
      video.tagIds.push("pending-review");
      for (const id of video.tagIds)
        if (!data.tags.some((t) => t.id === id))
          data.tags.push({
            id,
            name:
              (
                {
                  on: "On Vocal",
                  off: "Off Vocal",
                  "vocal-unmarked": "未标注Vocal",
                  "pending-review": "待审核",
                  "custom-time-anomaly": "时间异常",
                } as Record<string, string>
              )[id] || id,
            scope: "video",
          });
    }
    data.videos.push(...added);
    added.forEach((video) => existingUrls.add(resourceIdentity(video.url)));
    count += added.length;
  }
  if (count) {
    enforceUploaderTags(data);
    enforceRecordingStatus(data);
    validateLibrary(data);
  }
  counts.added = count;
  return {
    data,
    added: count,
    reviews,
    counts,
    hasResources: existingUrls.size > 0,
  };
}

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
    throw Object.assign(new Error("请选择已保存的歌曲"), { status: 400 });
  return acceptTaskSubmission(
    pool,
    { requestId, actor, kind: "search", intent: [...new Set(trackIds)] },
    async (client) => {
      await searchRepository.lockSubmissions(client);
      const data = await libraryRepository.readLibraryData(client);
      const ids = [...new Set<string>(trackIds)];
      if (ids.some((id) => !data?.tracks.some((t) => t.id === id)))
        throw Object.assign(new Error("选中歌曲尚未保存到服务器"), {
          status: 400,
        });
      const active = (await searchRepository.activeForMerge(client)).rows;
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
      const merged = [
        ...new Set([...waiting.flatMap((job) => job.track_ids), ...ids]),
      ].filter((id) => !occupied.has(id));
      const trackActors: Record<string, Actor | null> = Object.assign(
        Object.create(null),
        ...waiting.map((job) => job.track_actors || {}),
      );
      for (const job of waiting)
        for (const id of job.track_ids)
          if (!Object.hasOwn(trackActors, id))
            trackActors[id] = job.actor || null;
      if (actor)
        for (const id of ids)
          if (!Object.hasOwn(trackActors, id)) trackActors[id] = actor;
      if (waiting.length) {
        const target = waiting[0];
        const row = (
          await searchRepository.replaceTracks(client, [
            target.id,
            JSON.stringify(merged),
          ])
        ).rows[0];
        for (const extra of waiting.slice(1))
          await searchRepository.cancelMergedJob(client, [extra.id]);
        if (actor) {
          await searchRepository.updateTrackActors(client, [
            row.id,
            JSON.stringify(trackActors),
          ]);
          await recordActivity(client, actor, "search.submit", {
            jobId: row.id,
            trackIds: ids,
          });
        }
        return row;
      }
      if (!merged.length) return active[0];
      const row = (
        await searchRepository.insertSearch(client, [
          randomUUID(),
          JSON.stringify(merged),
        ])
      ).rows[0];
      if (actor) {
        await searchRepository.updateActorAndTracks(client, [
          row.id,
          JSON.stringify(actor),
          JSON.stringify(trackActors),
        ]);
        await recordActivity(client, actor, "search.submit", {
          jobId: row.id,
          trackIds: ids,
        });
      }
      return row;
    },
    async (client, id) => {
      return (await searchRepository.readJob(client, [id])).rows[0];
    },
  );
}
export async function latestResourceJob(pool: DatabaseQuery) {
  const jobs = (await searchRepository.readActiveJobs(pool)).rows;
  const job = jobs[0] || (await searchRepository.readLastJob(pool)).rows[0];
  if (!job) return null;
  const { actor, track_actors, ...publicJob } = job;
  const completed = (job.completed || 0) + (job.retry_completed || 0);
  const remaining =
    Math.max(0, job.track_ids.length - (job.completed || 0)) +
    Math.max(
      0,
      (job.retry_track_ids?.length || 0) - (job.retry_completed || 0),
    );
  const average =
    completed && job.elapsed_seconds > 0 ? job.elapsed_seconds / completed : 30;
  return {
    ...publicJob,
    estimated_seconds: Math.ceil(remaining * Math.max(2, average)),
    estimate_provisional: !(completed && job.elapsed_seconds > 0),
    queued_jobs: jobs
      .slice(1)
      .map(
        ({ id, status, track_ids, created_at, job_type, source, total }) => ({
          id,
          status,
          track_ids,
          created_at,
          job_type,
          source,
          total,
        }),
      ),
    search_strategy: bilibili.policy.snapshot(),
  };
}

export async function cancelResourceJob(pool: DatabaseQuery, id: unknown) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await searchRepository.cancelActiveJob(pool, [id])).rows[0];
  if (row) return row;
  const existing = (await searchRepository.readJob(pool, [id])).rows[0];
  if (!existing) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return existing;
}

export async function setResourceJobPaused(
  pool: DatabaseQuery,
  id: unknown,
  paused: boolean,
) {
  if (typeof id !== "string" || !id)
    throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  const row = (await searchRepository.setPause(pool, paused, [id])).rows[0];
  if (row) return row;
  const existing = (await searchRepository.readJob(pool, [id])).rows[0];
  if (!existing) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return existing;
}
