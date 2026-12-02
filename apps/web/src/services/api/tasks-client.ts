import type {
  CheckJob,
  ResourceJob,
  TaskControl,
  TaskJob,
  TaskLane,
  TaskQueues,
  TaskStatus,
  VocalJob,
} from "../../domain/tasks/model.ts";
import { apiRequest, isRecord } from "./http.ts";

type Json = Record<string, unknown>;
const routes: Record<TaskLane, string> = {
  resource: "/resource-jobs",
  check: "/resource-checks",
  vocal: "/vocal-jobs",
};
const statuses = new Set<TaskStatus>([
  "queued",
  "running",
  "paused",
  "completed",
  "cancelled",
  "failed",
]);
const string = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const stringList = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
const objects = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

function base(value: unknown): Json & { id: string; status: TaskStatus } {
  if (
    !isRecord(value) ||
    !string(value.id) ||
    !statuses.has(value.status as TaskStatus)
  )
    throw new Error("任务响应格式不正确");
  return value as Json & { id: string; status: TaskStatus };
}
function common(data: ReturnType<typeof base>): TaskJob {
  return {
    id: data.id,
    status: data.status,
    total: typeof data.total === "number" ? number(data.total) : null,
    currentTitle: string(data.current_title),
    estimatedSeconds:
      typeof data.estimated_seconds === "number" &&
      Number.isFinite(data.estimated_seconds)
        ? data.estimated_seconds
        : undefined,
    estimateProvisional: data.estimate_provisional === true,
  };
}

function resource(value: unknown, includeQueue = true): ResourceJob {
  const row = base(value),
    source = isRecord(row.source) ? row.source : {},
    stats = isRecord(row.attribution_counts)
      ? row.attribution_counts
      : undefined;
  const trackIds = stringList(row.track_ids);
  const isImport = row.job_type === "import";
  const job = common(row);
  return {
    ...job,
    trackIds,
    isImport,
    source: { kind: string(source.kind), input: string(source.input) },
    total: isImport ? job.total : trackIds.length,
    pending: number(row.pending),
    completed: number(row.completed),
    added: number(row.added),
    skipped: number(row.skipped),
    failures: objects(row.failures).map((f) => ({
      trackId: string(f.trackId),
      message: string(f.message),
      code: string(f.code),
    })),
    resourceCount: Array.isArray(row.resource_track_ids)
      ? row.resource_track_ids.length
      : null,
    retryNotBefore: string(row.retry_not_before),
    cooldownUntil: isRecord(row.search_strategy)
      ? number(row.search_strategy.cooldownUntil)
      : 0,
    attribution: stats
      ? {
          duplicate: number(stats.duplicate),
          noName: number(stats.noName),
          ambiguous: number(stats.ambiguous),
          metadataFailure: number(stats.metadataFailure),
        }
      : undefined,
    queued: includeQueue
      ? objects(row.queued_jobs).map((item) => resource(item, false))
      : [],
  };
}

function check(value: unknown): CheckJob {
  const row = base(value);
  return {
    ...common(row),
    checked: number(row.checked),
    unavailable: number(row.unavailable),
    skipped: number(row.skipped),
    failed: number(row.failed),
    lastError: string(row.last_error),
  };
}

function vocal(value: unknown): VocalJob {
  const row = base(value);
  return {
    ...common(row),
    completed: number(row.completed),
    labeled: number(row.labeled),
    review: number(row.review_count),
    failed: number(row.failed),
    skipped: number(row.skipped),
    phase: string(row.current_phase),
    seconds: number(row.current_seconds),
    duration: number(row.current_duration),
  };
}

function jobs<T>(body: unknown, decode: (row: unknown) => T) {
  if (!isRecord(body) || !Array.isArray(body.jobs))
    throw new Error("任务列表格式不正确");
  return body.jobs.map(decode);
}

export async function readTaskQueues(): Promise<Partial<TaskQueues>> {
  const [r, c, v] = await Promise.allSettled([
    apiRequest(routes.resource, { cache: "no-store" }).then((row) =>
      row === null ? null : resource(row),
    ),
    apiRequest(routes.check, { cache: "no-store" }).then((body) =>
      jobs(body, check),
    ),
    apiRequest(routes.vocal, { cache: "no-store" }).then((body) =>
      jobs(body, vocal),
    ),
  ]);
  return {
    ...(r.status === "fulfilled" ? { resource: r.value } : {}),
    ...(c.status === "fulfilled" ? { check: c.value } : {}),
    ...(v.status === "fulfilled" ? { vocal: v.value } : {}),
  };
}

export type ManualIntent = {
  readonly trackId: string;
  readonly versionId: string | null;
  readonly urls: readonly string[];
};
export const startSearchTask = async (
  trackIds: readonly string[],
  requestId: string,
) =>
  resource(
    await apiRequest(routes.resource, { body: { trackIds, requestId } }),
  );
export const startSourceTask = async (input: string) =>
  resource(await apiRequest(routes.resource, { body: { source: { input } } }));
export const startManualTask = async (
  manualImport: ManualIntent,
  requestId: string,
) =>
  resource(
    await apiRequest(routes.resource, { body: { manualImport, requestId } }),
  );
export const startCheckTask = async (
  videoIds: readonly string[],
  requestId: string,
) => check(await apiRequest(routes.check, { body: { videoIds, requestId } }));
export const startVocalTask = async (
  videoIds: readonly string[],
  requestId: string,
) => vocal(await apiRequest(routes.vocal, { body: { videoIds, requestId } }));

export async function controlTask(
  lane: TaskLane,
  task: TaskJob,
  action: TaskControl,
) {
  const result = await apiRequest(routes[lane], {
    body: { id: task.id, action },
  });
  if (action === "dismiss") {
    if (isRecord(result) && stringList(result.protectedIds).includes(task.id))
      throw new Error("任务仍在执行或暂停，不能删除");
    return null;
  }
  return lane === "resource"
    ? resource(result)
    : lane === "check"
      ? check(result)
      : vocal(result);
}
