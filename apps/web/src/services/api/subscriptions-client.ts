import { apiRequest } from "./http.ts";

export type SubscriptionKind =
  "uploader" | "season" | "series" | "favorite" | "video";

export interface ScanResult {
  readonly found: number;
  readonly created: number;
  readonly reviewing?: number;
  readonly known: number;
  readonly failed: number;
}

export interface Subscription {
  readonly id: string;
  readonly kind: SubscriptionKind;
  readonly target: string;
  readonly ownerMid: number | null;
  readonly ownerName: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly intervalHours: number;
  readonly running: boolean;
  readonly queuePosition: number | null;
  readonly queuedFull: boolean;
  readonly lastStopped: boolean;
  readonly lastRunAt: string | null;
  readonly lastResult: ScanResult | null;
  readonly lastError: string | null;
}

export type SubscriptionFields = Partial<
  Pick<Subscription, "name" | "enabled" | "intervalHours">
>;

export const listSubscriptions = async () =>
  (await apiRequest("/subscriptions")) as Subscription[];

export const createSubscription = async (
  link: string,
  fields: SubscriptionFields = {},
) =>
  (await apiRequest("/subscriptions", {
    body: { link, ...fields },
  })) as Subscription;

export const updateSubscription = async (
  id: string,
  fields: SubscriptionFields,
) =>
  (await apiRequest("/subscriptions/" + encodeURIComponent(id), {
    method: "PATCH",
    body: fields,
  })) as Subscription;

export const deleteSubscription = async (id: string) => {
  await apiRequest("/subscriptions/" + encodeURIComponent(id), {
    method: "DELETE",
    body: {},
  });
};

/** 立即扫描：后台开始，返回最新状态 */
export const runSubscription = async (id: string) =>
  (await apiRequest("/subscriptions/" + encodeURIComponent(id) + "/run", {
    body: {},
  })) as Subscription;

/** 停止正在进行的扫描或取消排队，返回最新状态 */
export const stopSubscription = async (id: string) =>
  (await apiRequest("/subscriptions/" + encodeURIComponent(id) + "/stop", {
    body: {},
  })) as Subscription;

export interface MaintenanceSettings {
  readonly fullScanEvery: number;
  readonly recheckHours: number;
  readonly checkIntervalHours: number;
}

export interface AvailabilityStatus {
  readonly runningSince: string | null;
  readonly lastFinishedAt: string | null;
  readonly pausedUntil: string | null;
  readonly checked: number;
  readonly changed: number;
  readonly unknown: number;
  readonly created: number;
  readonly reviewing?: number;
}

export const readMaintenance = async () =>
  (await apiRequest("/maintenance")) as {
    settings: MaintenanceSettings;
    status: AvailabilityStatus;
  };

export const updateMaintenance = async (
  settings: Partial<MaintenanceSettings>,
) =>
  (await apiRequest("/maintenance", {
    method: "PATCH",
    body: settings,
  })) as { settings: MaintenanceSettings; status: AvailabilityStatus };

/** 立即开始一次失效检查（后台进行） */
export const startAvailabilityCheck = async () =>
  (await apiRequest("/maintenance/check", { body: {} })) as {
    started: boolean;
  };
