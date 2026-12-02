import type { Actor } from "../../modules/accounts/model.js";

export type JobStatus =
  "queued" | "running" | "paused" | "completed" | "cancelled" | "failed";

export interface Job extends Record<string, unknown> {
  id: string;
  status: JobStatus;
  completed: number;
  actor: Actor | null;
  current_title: string | null;
  created_at: Date;
  elapsed_seconds: number;
}
