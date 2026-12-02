export type TaskLane = "resource" | "check" | "vocal";
export type TaskStatus =
  "queued" | "running" | "paused" | "completed" | "cancelled" | "failed";
export type TaskControl = "pause" | "resume" | "cancel" | "dismiss";

export interface TaskJob {
  readonly id: string;
  readonly status: TaskStatus;
  readonly total: number | null;
  readonly currentTitle: string;
  readonly estimatedSeconds: number | undefined;
  readonly estimateProvisional: boolean;
}

export interface ResourceJob extends TaskJob {
  readonly trackIds: readonly string[];
  readonly isImport: boolean;
  readonly source: { readonly kind: string; readonly input: string };
  readonly completed: number;
  readonly added: number;
  readonly pending: number;
  readonly skipped: number;
  readonly failures: readonly {
    readonly trackId: string;
    readonly message: string;
    readonly code: string;
  }[];
  readonly resourceCount: number | null;
  readonly retryNotBefore: string;
  readonly cooldownUntil: number;
  readonly attribution?: {
    readonly duplicate: number;
    readonly noName: number;
    readonly ambiguous: number;
    readonly metadataFailure: number;
  };
  readonly queued: readonly ResourceJob[];
}
export interface CheckJob extends TaskJob {
  readonly checked: number;
  readonly unavailable: number;
  readonly skipped: number;
  readonly failed: number;
  readonly lastError: string;
}
export interface VocalJob extends TaskJob {
  readonly completed: number;
  readonly labeled: number;
  readonly review: number;
  readonly failed: number;
  readonly skipped: number;
  readonly phase: string;
  readonly seconds: number;
  readonly duration: number;
}

export interface TaskQueues {
  readonly resource: ResourceJob | null;
  readonly check: readonly CheckJob[];
  readonly vocal: readonly VocalJob[];
}

export const blankQueues: TaskQueues = { resource: null, check: [], vocal: [] };
export function activeTask(job?: Pick<TaskJob, "status"> | null) {
  return (
    job?.status === "queued" ||
    job?.status === "running" ||
    job?.status === "paused"
  );
}
