import type { Job } from "../../infra/jobs/model.js";

export interface VocalItem {
  videoId: string;
  title: string;
  url: string;
  relabel?: boolean;
  expectedTags?: string[];
}
export interface VocalResult {
  mean?: number | null;
  coverage?: number;
  durationSeconds?: number;
  error?: string;
}
export interface VocalJob extends Job {
  items: VocalItem[];
  labeled: number;
  review_count: number;
  failed: number;
  skipped: number;
  current_phase: "memory-wait" | "download" | "inference" | null;
  current_attempts: number;
  current_seconds: number;
  current_duration: number | null;
  updated_at: Date;
}
export interface PreparedAudio {
  source: string;
  directory: string;
  duration: number;
  needsReview: boolean;
}
export interface VocalModel {
  readonly failure: unknown;
  infer(
    source: string,
    progress: (seconds: number) => void,
    signal: AbortSignal,
  ): Promise<VocalResult>;
  close(): void;
}
export interface VocalPolicy {
  offThreshold: number;
  onThreshold: number;
  reviewOnMeanThreshold: number;
  reviewOnCoverageThreshold: number;
}
