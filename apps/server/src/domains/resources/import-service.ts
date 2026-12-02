import type { Pool, PoolClient } from "pg";
import type { BilibiliPart, DetailedVideo, SourceInput } from "@atlas/bilibili";
import type { DatabaseQuery } from "../../db/database.js";
import type { Actor } from "../accounts/model.js";
import type {
  LibraryData,
  LibraryRow,
  LibraryVideo,
} from "../library/model.js";
import type {
  ImportJob,
  JobFailure,
  ManualSource,
  ReviewPart,
} from "./model.js";
import * as searchRepository from "./search-repository.js";
import * as repository from "./import-repository.js";
import * as libraryRepository from "../library/task-repository.js";
import { acceptTaskSubmission } from "../tasks/submission.js";
import { saveHistorySnapshot } from "../library/history.js";
import { randomUUID } from "node:crypto";
import { detectImportSource, parseImportSource } from "@atlas/bilibili";
import { transaction } from "../../db/database.js";
import { validateLibrary } from "../library/model.js";
import { enforceRecordingStatus } from "../library/tags.js";
import { enforceUploaderTags } from "../library/tags.js";
import {
  planSourceImport,
  tagNewResources,
  videoSourceTags,
  sourceImportCandidates,
  sourceCandidateQuery,
} from "@atlas/shared/rules/new-resource-rules";
import { resourceIdentity } from "@atlas/shared/rules/search-rules";
import { recordActivity } from "../accounts/repository.js";
import { inferVideoTags } from "@atlas/shared/rules/tag-rules";

export { importJobSchema } from "./import-repository.js";

export async function createImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
) {
  let source = value as SourceInput | { kind?: "auto"; input: string };
  if (!source || typeof source.input !== "string" || source.input.length > 2000)
    throw Object.assign(Error("请输入来源链接或 ID"), { status: 400 });
  try {
    if (!source.kind || source.kind === "auto")
      source = detectImportSource(source.input);
    parseImportSource(source.kind!, source.input);
  } catch (error) {
    (error as JobFailure).status = 400;
    throw error;
  }
  const input = { kind: source.kind, input: source.input.trim() };
  return transaction(pool, async (client) => {
    await searchRepository.lockSubmissions(client);
    const existing = (
      await repository.findActiveImport(client, [JSON.stringify(input)])
    ).rows[0];
    if (existing) return existing;
    const row = (
      await repository.insertImport(client, [
        randomUUID(),
        JSON.stringify(input),
        JSON.stringify({ page: 1, position: 0 }),
        input.kind === "video" ? 1 : null,
      ])
    ).rows[0];
    if (actor) {
      await repository.writeImportActor(client, [
        row.id,
        JSON.stringify(actor),
      ]);
      await recordActivity(client, actor, "import.submit", {
        jobId: row.id,
        source: input,
      });
    }
    return row;
  });
}

export async function createManualImportJob(
  pool: Pool,
  value: unknown,
  actor?: Actor | null,
  requestId?: unknown,
) {
  const input = value as {
    trackId: string;
    versionId?: string | null;
    urls: unknown[];
  };
  if (
    !input ||
    typeof input.trackId !== "string" ||
    (input.versionId != null && typeof input.versionId !== "string") ||
    !Array.isArray(input.urls) ||
    !input.urls.length ||
    input.urls.length > 50
  )
    throw Object.assign(Error("请选择一首歌曲并输入 1 至 50 个视频链接"), {
      status: 400,
    });
  const urls = [
    ...new Set(
      input.urls.map((value) => {
        if (typeof value !== "string" || value.length > 2000)
          throw Object.assign(Error("视频链接无效"), { status: 400 });
        try {
          const canonical = parseImportSource("video", value).url,
            part = new URL(value).searchParams.get("p");
          if (part !== null && !/^[1-9]\d{0,4}$/.test(part))
            throw Error("分 P 编号无效");
          return canonical + (part ? "?p=" + part : "");
        } catch (error) {
          throw Object.assign(error as Error, { status: 400 });
        }
      }),
    ),
  ];
  return acceptTaskSubmission(
    pool,
    {
      requestId,
      actor,
      kind: "manual",
      intent: {
        trackId: input.trackId,
        versionId: input.versionId || null,
        urls,
      },
    },
    async (client) => {
      await searchRepository.lockSubmissions(client);
      const data = (await libraryRepository.readTaskLibrary(client)).rows[0]
        ?.data;
      const track = data?.tracks.find((t) => t.id === input.trackId);
      if (!track)
        throw Object.assign(Error("目标歌曲已删除，请刷新后重试"), {
          status: 409,
        });
      const versions = data!.versions.filter((v) => v.trackId === track.id),
        versionId =
          input.versionId || (versions.length === 1 ? versions[0].id : null);
      if (
        (versionId && !versions.some((v) => v.id === versionId)) ||
        (!versionId && versions.length > 1)
      )
        throw Object.assign(Error("请选择这首歌曲的原唱"), { status: 400 });
      const source = {
        kind: "manual",
        input: track.title,
        trackId: track.id,
        versionId,
        urls,
      };
      const existing = (
        await repository.findActiveImport(client, [JSON.stringify(source)])
      ).rows[0];
      if (existing) return existing;
      const row = (
        await repository.insertImport(client, [
          randomUUID(),
          JSON.stringify(source),
          JSON.stringify({ page: 1, position: 0 }),
          urls.length,
        ])
      ).rows[0];
      if (actor) {
        await repository.writeImportActor(client, [
          row.id,
          JSON.stringify(actor),
        ]);
        await recordActivity(client, actor, "import.manual-submit", {
          jobId: row.id,
          source,
        });
      }
      return row;
    },
    async (client, id) => {
      return (await searchRepository.readJob(client, [id])).rows[0];
    },
  );
}
function duration(value: unknown) {
  if (typeof value === "string" && value.includes(":")) return value;
  const n = Math.max(0, Math.floor(Number(value) || 0)),
    hours = Math.floor(n / 3600),
    minutes = Math.floor((n % 3600) / 60),
    seconds = String(n % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}
export function unclassifiedTrack(data: LibraryData) {
  let track =
    data.tracks.find((t) => t.id === "unclassified-resources") ||
    data.tracks.find((t) => t.title === "未归类");
  if (!track) {
    track = {
      id: "unclassified-resources",
      title: "未归类",
      aliases: [],
      tagIds: [],
      note: "",
    };
    data.tracks.push(track);
  }
  return track;
}
export function appendImportPart(
  data: LibraryData,
  item: DetailedVideo,
  part: BilibiliPart,
  trackId: string,
  versionId?: string | null,
  { manual = false } = {},
) {
  const track = data.tracks.find((t) => t.id === trackId);
  if (!track)
    throw Object.assign(Error("目标歌曲已删除，请重新核对"), { status: 409 });
  const songVersions = data.versions.filter((v) => v.trackId === trackId),
    ids = new Set(songVersions.map((v) => v.id));
  const url = `https://www.bilibili.com/video/${item.bvid}/?p=${Number(part.page) || 1}`;
  if (
    data.videos.some(
      (v) =>
        ids.has(v.songVersionId) &&
        resourceIdentity(v.url) === resourceIdentity(url),
    )
  )
    return 0;
  let version = versionId
    ? songVersions.find((v) => v.id === versionId)
    : songVersions.length === 1
      ? songVersions[0]
      : songVersions.find((v) => v.displayName === "待确认演唱者");
  if (versionId && !version)
    throw Object.assign(Error("原唱已变化，请重新核对"), { status: 409 });
  if (!version) {
    version = {
      id: "version-background-" + randomUUID(),
      trackId,
      displayName: "待确认演唱者",
      tagIds: [],
      note: "",
    };
    data.versions.push(version);
  }
  const video: LibraryVideo = {
    id: "video-background-" + randomUUID(),
    songVersionId: version.id,
    title:
      item.title +
      (item.parts?.length > 1 ? ` / ${part.part || "P" + part.page}` : ""),
    sourceTitle: item.title,
    sourcePartTitle: part.part || "",
    sourceTags: videoSourceTags(item),
    url,
    platform: "Bilibili",
    duration: duration(part.duration),
    uploader: item.author || "",
    uploaderId: /^[1-9]\d*$/.test(String(item.uploaderId || ""))
      ? String(item.uploaderId)
      : null,
    priority: Number(item.videoWeight) || 0,
    weightMetadata: item.weightMetadata,
    available: true,
    reviewEligible: true,
    tagIds: [],
    note: "",
  };
  if (manual) {
    video.tagIds = inferVideoTags(item.title, part.part || "", url, [
      track.title,
      ...(track.aliases || []),
    ]);
    if (!video.tagIds.length) video.tagIds.push("vocal-unmarked");
  } else {
    tagNewResources([video], data.videos, [
      track.title,
      ...(track.aliases || []),
    ]);
    video.tagIds.push("pending-review");
  }
  for (const id of video.tagIds)
    if (!data.tags.some((t) => t.id === id))
      data.tags.push({
        id,
        name:
          (
            {
              on: "On Vocal",
              off: "Off Vocal",
              "pending-review": "待审核",
              "vocal-unmarked": "未标注Vocal",
              "custom-time-anomaly": "时间异常",
            } as Record<string, string>
          )[id] || id,
        scope: "video",
      });
  data.videos.push(video);
  return 1;
}
export async function saveImportedLibrary(
  client: PoolClient,
  row: LibraryRow,
  data: LibraryData,
  actor: Actor | null,
  jobId: string,
  { background = true } = {},
) {
  enforceUploaderTags(data);
  enforceRecordingStatus(data);
  validateLibrary(data);
  await saveHistorySnapshot(client, row.version, row.data, { background });
  const version = randomUUID();
  await libraryRepository.writeTaskLibrary(client, [data, version]);
  const oldTrackIds = new Set(row.data.tracks.map((t) => t.id)),
    oldResourceIds = new Set(row.data.videos.map((v) => v.id));
  await recordActivity(client, actor, "import.write", {
    jobId,
    version,
    previousVersion: row.version,
    trackIds: data.tracks
      .filter((t) => !oldTrackIds.has(t.id))
      .map((t) => t.id),
    resourceIds: data.videos
      .filter((v) => !oldResourceIds.has(v.id))
      .map((v) => v.id),
  });
}
export async function importItem(
  client: PoolClient,
  row: LibraryRow,
  item: DetailedVideo,
  jobId: string,
  actor: Actor | null,
) {
  if (item.metadataComplete === false || !item.parts?.length)
    throw Error("视频分P目录不完整，请重试");
  const data = structuredClone(row.data),
    plan = planSourceImport(data.tracks, item, data.versions);
  let added = 0,
    pending = 0;
  for (const entry of plan) {
    const id = resourceIdentity(
      `https://www.bilibili.com/video/${item.bvid}/?p=${entry.part.page || 1}`,
    );
    // Pending and ignored choices remain durable. A resolved review only
    // suppresses reimport while its resource still exists in the library.
    const review = (await repository.readReviewStatus(client, [id])).rows[0];
    if (
      review &&
      (review.status !== "resolved" ||
        data.videos.some((video) => resourceIdentity(video.url) === id))
    )
      continue;
    if (entry.trackId) {
      added += appendImportPart(
        data,
        item,
        entry.part,
        entry.trackId,
        entry.versionId,
      );
      continue;
    }
    if (data.videos.some((video) => resourceIdentity(video.url) === id))
      continue;
    const candidateIds = [
      ...new Set([
        ...(entry.candidateIds || []),
        ...sourceImportCandidates(
          data.tracks,
          sourceCandidateQuery(item, entry.part),
          { automatic: true, versions: data.versions },
        ).map((c) => c.track.id),
      ]),
    ];
    const needsReview = /(?:分词版|mv\s*&\s*live|live现场|cp联动)/iu.test(
      item.title,
    );
    if (!candidateIds.length && !needsReview && entry.status !== "review") {
      added += appendImportPart(
        data,
        item,
        entry.part,
        unclassifiedTrack(data).id,
      );
      continue;
    }
    pending += await saveResourceReview(
      client,
      jobId,
      item,
      {
        ...entry,
        candidateIds,
        reason: entry.status === "review" ? entry.reason : "fuzzy",
      },
      { reopenResolved: review?.status === "resolved" },
    );
  }
  if (added) await saveImportedLibrary(client, row, data, actor, jobId);
  return { added, pending, filtered: (item.parts || []).length - plan.length };
}
export async function importManualItem(
  client: PoolClient,
  row: LibraryRow,
  item: DetailedVideo,
  job: ImportJob,
  sourceUrl: string,
) {
  if (item.metadataComplete === false || !item.parts?.length)
    throw Error("视频分P目录不完整，请重试");
  const data = structuredClone(row.data),
    source = job.source as ManualSource;
  const track = data.tracks.find((t) => t.id === source.trackId);
  if (!track)
    throw Object.assign(Error("目标歌曲已删除，请重新选择歌曲"), {
      retryable: false,
    });
  const versions = data!.versions.filter((v) => v.trackId === track.id);
  if (
    (source.versionId && !versions.some((v) => v.id === source.versionId)) ||
    (!source.versionId && versions.length > 1)
  )
    throw Object.assign(Error("目标原唱已变化，请重新选择"), {
      retryable: false,
    });
  const selected = new URL(sourceUrl).searchParams.get("p"),
    parts = selected
      ? item.parts.filter((p) => Number(p.page) === Number(selected))
      : item.parts;
  if (!parts.length)
    throw Object.assign(Error("指定的视频分P不存在，请检查链接"), {
      retryable: false,
    });
  let added = 0;
  for (const part of parts)
    added += appendImportPart(data, item, part, track.id, source.versionId, {
      manual: true,
    });
  if (added) await saveImportedLibrary(client, row, data, job.actor, job.id);
  return { added, pending: 0, filtered: 0 };
}
export async function saveResourceReview(
  client: PoolClient,
  jobId: string,
  item: DetailedVideo,
  entry: ReviewPart,
  { reopenResolved = false } = {},
) {
  const id = resourceIdentity(
    `https://www.bilibili.com/video/${item.bvid}/?p=${entry.part.page || 1}`,
  );
  const payload = {
    item: { ...item, parts: [entry.part] },
    partCount: item.parts.length,
    part: entry.part,
    candidateIds: entry.candidateIds || [],
    reason: entry.reason,
  };
  const saved = await repository.upsertReview(client, [
    id,
    jobId,
    JSON.stringify(payload),
    reopenResolved,
  ]);
  return saved.rows.length;
}
export async function listImportReviews(
  pool: DatabaseQuery,
  page: number | string = 1,
) {
  const index = Number(page);
  if (!Number.isInteger(index) || index < 1 || index > 100000)
    throw Object.assign(Error("页码无效"), { status: 400 });
  const total = Number(
    (await repository.countPendingReviews(pool)).rows[0].count,
  );
  const items = (await repository.listPendingReviews(pool, [(index - 1) * 30]))
    .rows;
  return { items, total, page: index };
}
export async function resolveImportReview(
  pool: Pool,
  value: unknown,
  actor: Actor | null,
) {
  const input = value as {
    id: string;
    action: string;
    trackId?: string;
    versionId?: string | null;
    targets?: { trackId: string; versionId?: string | null }[];
  };
  if (
    !input ||
    typeof input.id !== "string" ||
    !["match", "unclassified", "ignore"].includes(input.action)
  )
    throw Object.assign(Error("核对操作无效"), { status: 400 });
  return transaction(pool, async (client) => {
    const review = (await repository.lockReview(client, [input.id])).rows[0];
    if (!review)
      throw Object.assign(Error("待核对资源不存在"), { status: 404 });
    if (review.status !== "pending") return { status: review.status, added: 0 };
    let added = 0,
      trackId = input.trackId;
    if (input.action !== "ignore") {
      const row = (await libraryRepository.lockTaskLibrary(client)).rows[0];
      const data = structuredClone(row.data);
      if (input.action === "unclassified") trackId = unclassifiedTrack(data).id;
      const selections: { trackId?: string; versionId?: string | null }[] =
        input.action === "unclassified"
          ? [{ trackId }]
          : input.targets || [{ trackId, versionId: input.versionId }];
      if (
        !Array.isArray(selections) ||
        !selections.length ||
        selections.length > 100 ||
        selections.some(
          (s) =>
            !s ||
            typeof s.trackId !== "string" ||
            (s.versionId != null && typeof s.versionId !== "string"),
        )
      )
        throw Object.assign(Error("请选择有效的歌曲和原唱"), { status: 400 });
      const seen = new Set<string>();
      for (const selection of selections) {
        if (seen.has(selection.trackId!)) continue;
        seen.add(selection.trackId!);
        added += appendImportPart(
          data,
          review.payload.item,
          review.payload.part,
          selection.trackId!,
          selection.versionId,
        );
      }
      trackId = selections[0].trackId;
      if (added || input.action === "match")
        await saveImportedLibrary(client, row, data, actor, review.job_id, {
          background: false,
        });
    }
    const status = input.action === "ignore" ? "ignored" : "resolved";
    await repository.resolveReview(client, [input.id, status, trackId || null]);
    await recordActivity(client, actor, "import.review", {
      reviewId: input.id,
      action: input.action,
      status,
      trackId,
      targets: input.targets,
      added,
    });
    return { status, added, trackId };
  });
}
