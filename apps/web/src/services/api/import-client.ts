import { apiRequest } from "./http.ts";

export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface Worker {
  readonly name: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  readonly lastSeenAt: string;
  readonly online: boolean;
}

export interface WorkerJob {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly status: "queued" | "running" | "done" | "failed";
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
  readonly status: "pending" | "imported" | "discarded" | "superseded";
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
  readonly artist: string;
  readonly aliases: readonly string[];
  readonly tags: readonly { name: string; kind: string }[];
  readonly note: string;
}

export interface CatalogPreview extends Omit<
  CatalogSummary,
  "reviews" | "failures"
> {
  readonly songs: readonly ImportSong[];
  readonly reviews: readonly {
    kind: string;
    ref?: string;
    title?: string;
    detail?: string;
  }[];
  readonly failures: readonly {
    stage?: string;
    url?: string;
    reason?: string;
  }[];
}

export const listKeys = async () => (await apiRequest("/keys")) as ApiKey[];
export const createKey = async (name: string) =>
  (await apiRequest("/keys", { body: { name } })) as ApiKey & {
    token: string;
  };
export const revokeKey = async (id: string) =>
  (await apiRequest("/keys/" + encodeURIComponent(id), {
    method: "DELETE",
    body: {},
  })) as ApiKey;

export const listWorkers = async () =>
  (await apiRequest("/workers")) as Worker[];
export const listJobs = async () =>
  (await apiRequest("/workers/jobs")) as WorkerJob[];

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
