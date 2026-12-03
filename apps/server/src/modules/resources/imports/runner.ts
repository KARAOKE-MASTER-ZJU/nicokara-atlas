import type { Pool } from "pg";
import { transaction } from "@/infra/db/database.js";
import { createHash } from "node:crypto";
import type { DetailedVideo, SourceInput, SourceItem } from "@atlas/bilibili";
import { abortableSleep, parseImportSource } from "@atlas/bilibili";
import type {
  ImportCursor,
  ImportJob,
  JobFailure,
} from "@/modules/resources/queue/model.js";
import { readImportRequest } from "./lookup.js";
import { importItem, prepareSourceParts } from "./source.js";
import { importManualItem } from "./manual.js";
import type { PreparedSource } from "./source.js";
import { monitorRunningJob } from "@/modules/resources/queue/monitor.js";
import * as queueRepository from "@/modules/resources/queue/repository.js";
import * as importRepository from "./repository.js";
import * as libraryRepository from "@/modules/library/repository.js";

export function importSourceKey(source: SourceInput) {
  return (
    source.kind +
    ":" +
    JSON.stringify(parseImportSource(source.kind, source.input))
  );
}

export function importItemFingerprint(item: SourceItem) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        item.bvid,
        item.title || "",
        item.sourceSignature || "",
        !!item.unavailable,
      ]),
    )
    .digest("hex");
}

export async function runImportJob(
  pool: Pool,
  initial: ImportJob,
  {
    now = Date.now,
    wait = abortableSleep,
    read = readImportRequest,
  }: ImportRunOptions = {},
) {
  let job = initial;
  while (job.status === "running") {
    const monitor = await monitorRunningJob(pool, job.id);
    try {
      if (
        monitor.signal.aborted ||
        !(await advanceImport(pool, job, monitor.signal, read, wait))
      )
        return;
    } catch (cause) {
      if (!monitor.signal.aborted)
        await recordImportFailure(pool, job.id, cause as JobFailure, now);
      return;
    } finally {
      monitor.stop();
    }
    job = (await queueRepository.readJob(pool, [job.id])).rows[0] as ImportJob;
  }
}

interface ImportRunOptions {
  now?: () => number;
  wait?: typeof abortableSleep;
  read?: typeof readImportRequest;
}

type ImportPage = ImportCursor & {
  page: number;
  position: number;
  items: SourceItem[];
};

/** 从任务游标恢复当前页和页内位置。已有页内容就继续使用，首次进入这一页才去来源取清单。 */
async function loadPage(
  pool: Pool,
  job: ImportJob,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
): Promise<ImportPage> {
  const cursor = { page: 1, position: 0, ...job.cursor };
  if (cursor.items) return { ...cursor, items: cursor.items };
  let page: ImportPage;
  let total = job.total;
  if (job.source.kind === "manual") {
    page = {
      ...cursor,
      items: job.source.urls.map((url) => ({ url })),
      finished: true,
    };
  } else if (job.source.kind === "video") {
    page = {
      ...cursor,
      items: [{ url: parseImportSource("video", job.source.input).url }],
      finished: true,
    };
  } else {
    const result = await read(
      {
        type: "source",
        input: {
          kind: job.source.kind,
          input: job.source.input,
          page: cursor.page,
          after: cursor.sourceCursor || undefined,
        },
      },
      signal,
      { wait },
    );
    if (!Array.isArray(result.items) || typeof result.finished !== "boolean")
      throw Error("来源分页结果不完整");
    page = {
      ...cursor,
      items: result.items,
      finished: result.finished,
      position: 0,
      nextSourceCursor: result.nextSourceCursor,
    };
    total =
      result.total ??
      (result.finished ? Number(job.completed) + result.items.length : null);
  }
  await importRepository.setPage(pool, [job.id, JSON.stringify(page), total]);
  return page;
}

interface ImportItemState {
  sourceKey: string | null;
  fingerprint: string | null;
  skipped: boolean;
  video?: DetailedVideo;
  prepared?: PreparedSource;
}

async function loadItem(
  pool: Pool,
  job: ImportJob,
  item: SourceItem,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
): Promise<ImportItemState> {
  const sourceKey =
    job.source.kind !== "video" && /^BV[0-9A-Za-z]{10}$/.test(item.bvid || "")
      ? importSourceKey(job.source as SourceInput)
      : null;
  const fingerprint = sourceKey ? importItemFingerprint(item) : null;
  const previous = sourceKey
    ? (await importRepository.readFingerprint(pool, [sourceKey, item.bvid]))
        .rows[0]
    : undefined;
  const skipped = !!sourceKey && previous?.fingerprint === fingerprint;
  if (skipped || item.unavailable) return { sourceKey, fingerprint, skipped };
  const result = await read(
    {
      type: "collection",
      input: {
        url: item.url || `https://www.bilibili.com/video/${item.bvid}/`,
        bulk: true,
        manual: job.source.kind === "manual",
      },
    },
    signal,
    { wait },
  );
  if (result && !result.item?.parts?.length) throw Error("视频分P列表不完整");
  const video = result?.item;
  const prepared =
    video && job.source.kind !== "manual"
      ? await prepareSourceParts(pool, video)
      : undefined;
  return { sourceKey, fingerprint, skipped, video, prepared };
}

/** 提交当前视频的入库或核对结果，保存来源指纹，并将页内位置移到下一项。它们属于同一事务。 */
async function commitItem(
  pool: Pool,
  job: ImportJob,
  page: ImportPage,
  item: SourceItem,
  state: ImportItemState,
) {
  await transaction(pool, async (client) => {
    // 读取视频时用户可能刚点了暂停。先锁任务确认仍在运行，再锁曲库写本项结果。
    const locked = (await queueRepository.lockStatus(client, [job.id])).rows[0];
    if (locked?.status !== "running") return;
    let counts = { added: 0, pending: 0, filtered: 0 };
    if (state.video) {
      const row = await libraryRepository.requireLockedLibrary(
        client,
        state.prepared?.snapshot,
      );
      counts =
        job.source.kind === "manual"
          ? await importManualItem(client, row, state.video, job, item.url!)
          : await importItem(
              client,
              row,
              state.video,
              job.id,
              job.actor,
              state.prepared,
            );
    }
    if (state.sourceKey && !state.skipped)
      await importRepository.saveFingerprint(client, [
        state.sourceKey,
        item.bvid,
        state.fingerprint,
      ]);
    if (state.skipped) await importRepository.markSkipped(client, [job.id]);
    await importRepository.completeItem(client, [
      job.id,
      JSON.stringify({ ...page, position: page.position + 1 }),
      counts.added,
      counts.pending,
      counts.filtered,
    ]);
  });
}

async function advanceImport(
  pool: Pool,
  job: ImportJob,
  signal: AbortSignal,
  read: typeof readImportRequest,
  wait: typeof abortableSleep,
) {
  const page = await loadPage(pool, job, signal, read, wait);
  if (page.position >= page.items.length) {
    if (page.finished) {
      await importRepository.completeImport(pool, [job.id]);
      return false;
    }
    const cursor = {
      page: page.page + 1,
      position: 0,
      ...(page.nextSourceCursor ? { sourceCursor: page.nextSourceCursor } : {}),
    };
    await importRepository.setCursor(pool, [job.id, JSON.stringify(cursor)]);
  } else {
    const item = page.items[page.position];
    const started = await queueRepository.setRunningTitle(pool, [
      job.id,
      item.title || item.bvid || job.source.input,
    ]);
    if (!started.rows.length) return false;
    const state = await loadItem(pool, job, item, signal, read, wait);
    await commitItem(pool, job, page, item, state);
  }
  return true;
}

/** 来源本身已消失时结束任务。其他错误保留当前位置并暂停，可重试的错误同时设置恢复时间。 */
async function recordImportFailure(
  pool: Pool,
  id: string,
  error: JobFailure,
  now: () => number,
) {
  if (error.code === "SOURCE_NOT_FOUND") {
    await importRepository.failMissingSource(pool, [
      id,
      JSON.stringify([
        {
          message: error.message,
          code: error.code,
          upstreamCode: error.upstreamCode,
          retryable: false,
          attempts: error.attempts || 1,
        },
      ]),
    ]);
    return;
  }
  const resume =
    error.retryable === false ? null : new Date(now() + 600000).toISOString();
  await importRepository.pauseImport(pool, [
    id,
    resume,
    JSON.stringify([
      {
        message: error.message,
        attempts: error.attempts || 1,
        code: error.code,
        upstreamCode: error.upstreamCode,
        httpStatus: error.httpStatus,
        stage: error.stage,
        retryable: error.retryable,
      },
    ]),
  ]);
}
