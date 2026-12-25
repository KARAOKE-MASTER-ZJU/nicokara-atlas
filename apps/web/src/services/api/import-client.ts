import { apiRequest } from "./http.ts";

/** 一个工作程序（就是一个 API Key）：企划导入、人声检测等 */
export interface Worker {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  // 管理员授予这个工作程序的权限
  readonly scopes: readonly WorkerScope[];
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly online: boolean;
}

export type WorkerScope = "import" | "vocal" | "collect" | "review" | "curate";
export const workerScopes: Record<WorkerScope, string> = {
  import: "企划导入",
  vocal: "人声检测",
  collect: "收录",
  review: "审核",
  curate: "整理曲库",
};

export interface WorkerJob {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  // stopped：被管理员取消，不算失败
  readonly status: "queued" | "running" | "done" | "failed" | "stopped";
  readonly runId: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

export interface CatalogSummary {
  readonly id: string;
  readonly source: string;
  readonly total: number;
  readonly newSongs: number;
  readonly reviews: number;
  readonly failures: number;
  readonly status:
    "pending" | "imported" | "discarded" | "completed" | "superseded";
  readonly result: { created: number; existing: number } | null;
  readonly receivedAt: string;
  readonly decidedAt: string | null;
}

export interface ImportSource {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly intervalHours: number;
  readonly autoImport: boolean;
  readonly lastRequestedAt: string | null;
  readonly latest: CatalogSummary | null;
}

export interface ImportSong {
  readonly ref: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly aliases: readonly string[];
  // 分类路径，每条从上级到下级；旧格式的目录没有
  readonly categories?: readonly (readonly string[])[];
  readonly note: string;
}

export interface ImportReviewEntry {
  readonly kind: string;
  readonly ref?: string;
  readonly title?: string;
  readonly detail?: string;
  readonly artists?: readonly string[];
  readonly aliases?: readonly string[];
  readonly categories?: readonly (readonly string[])[];
  readonly note?: string;
  readonly actionable?: boolean;
  readonly matches?: readonly string[];
  readonly songId?: string | null;
}

export interface CatalogPreview extends Omit<
  CatalogSummary,
  "reviews" | "failures"
> {
  readonly songs: readonly ImportSong[];
  readonly reviews: readonly ImportReviewEntry[];
  readonly incomplete?: readonly ImportReviewEntry[];
  readonly automatic?: readonly ImportReviewEntry[];
  readonly ignored?: readonly ImportReviewEntry[];
  readonly failures: readonly {
    stage?: string;
    url?: string;
    reason?: string;
  }[];
}

/** 添加工作程序：生成它的 API Key，明文只返回这一次 */
export const createWorker = async (
  name: string,
  scopes: readonly WorkerScope[],
) =>
  (await apiRequest("/keys", { body: { name, scopes } })) as {
    id: string;
    name: string;
    token: string;
  };
/** 吊销导入程序（它的 API Key 立即失效） */
export const revokeWorker = async (id: string) =>
  apiRequest("/keys/" + encodeURIComponent(id), { method: "DELETE", body: {} });

export const listWorkers = async () =>
  (await apiRequest("/workers")) as Worker[];
export const listJobs = async () =>
  (await apiRequest("/workers/jobs")) as WorkerJob[];
export const stopJob = async (id: string) =>
  (await apiRequest("/workers/jobs/" + encodeURIComponent(id) + "/stop", {
    body: {},
  })) as WorkerJob;

export const listSources = async () =>
  (await apiRequest("/import/sources")) as ImportSource[];
export const updateSource = async (
  id: string,
  data: Partial<Pick<ImportSource, "enabled" | "intervalHours" | "autoImport">>,
) =>
  (await apiRequest("/import/sources/" + encodeURIComponent(id), {
    method: "PATCH",
    body: data,
  })) as ImportSource;
export const runSource = async (id: string) =>
  (await apiRequest("/import/sources/" + encodeURIComponent(id) + "/run", {
    body: {},
  })) as WorkerJob;

export const readPreview = async (id: string) =>
  (await apiRequest(
    "/import/catalogs/" + encodeURIComponent(id),
  )) as CatalogPreview;
export const applyCatalog = async (id: string) =>
  (await apiRequest("/import/catalogs/" + encodeURIComponent(id) + "/apply", {
    body: {},
    timeout: 300_000,
  })) as CatalogSummary;
export const discardCatalog = async (id: string) =>
  (await apiRequest("/import/catalogs/" + encodeURIComponent(id) + "/discard", {
    body: {},
  })) as CatalogSummary;
export const ignoreReview = async (sourceId: string, ref: string) => {
  await apiRequest(
    "/import/sources/" + encodeURIComponent(sourceId) + "/ignored",
    {
      method: "PUT",
      body: { ref },
    },
  );
};
export const restoreReview = async (sourceId: string, ref: string) => {
  await apiRequest(
    "/import/sources/" + encodeURIComponent(sourceId) + "/ignored",
    {
      method: "DELETE",
      body: { ref },
    },
  );
};
