import type { BilibiliPart, Weighted } from "@atlas/bilibili";
import type { Job } from "../../../infra/jobs/model.js";

export interface CheckTarget {
  videoId: string;
  url: string;
  page: number;
}

export interface CheckItem {
  key: string;
  title: string;
  resources: CheckTarget[];
}

export interface CheckJob extends Job {
  items: CheckItem[];
  checked: number;
  unavailable: number;
  failed: number;
  skipped: number;
  last_error: string | null;
}

export interface InspectedPage extends BilibiliPart {
  cid: string;
}

export interface AvailableInspection {
  available: true;
  title?: string;
  pages: InspectedPage[];
  weighted?: Weighted;
}

export interface UnavailableInspection {
  available: false;
  reason: string;
  reasonCode?: string;
  code?: number;
}

export type Inspection = AvailableInspection | UnavailableInspection;

export interface InterruptedInspection {
  error?: string;
  skip?: boolean;
  skipped?: number;
}

export type CheckResult =
  | (Inspection & InterruptedInspection)
  | (InterruptedInspection & { available?: never });

export interface CheckEntry {
  index: number;
  key: string;
  result: CheckResult;
  checkedAt?: string;
}
