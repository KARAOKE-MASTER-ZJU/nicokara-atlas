import type {
  BilibiliFailure,
  BilibiliPart,
  BilibiliVideo,
  DetailedVideo,
  SearchResult,
  SourceInput,
  SourceItem,
  Weighted,
} from "@atlas/bilibili";
import type { Actor } from "../accounts/model.js";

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
export interface ResourceFailure extends BilibiliFailure {
  status?: number;
  attempts?: number;
  partialResult?: SearchResult;
  trackId?: string;
}
export type JobFailure = Error & ResourceFailure;

export interface ManualSource {
  kind: "manual";
  input: string;
  urls: string[];
  trackId: string;
  versionId: string | null;
}
export interface ImportCursor {
  page?: number;
  position?: number;
  items?: SourceItem[];
  finished?: boolean;
  sourceCursor?: string;
  nextSourceCursor?: string;
}
export interface ResourceJob extends Job {
  job_type: "search" | "import" | null;
  source?: SourceInput | ManualSource;
  cursor?: ImportCursor;
  total?: number | null;
  track_ids: string[];
  track_actors: Record<string, Actor | null>;
  retry_track_ids?: string[] | null;
  retry_completed: number;
  retry_not_before?: string | Date | null;
  attribution_counts?: Record<string, number>;
  failures: ResourceFailure[];
}
export type ImportJob = ResourceJob & { source: SourceInput | ManualSource };
export interface ReviewPart {
  part: BilibiliPart;
  candidateIds?: string[];
  reason?: string;
}
export interface ImportReview {
  status: "pending" | "resolved" | "ignored";
  job_id: string;
  payload: { item: DetailedVideo; part: BilibiliPart };
}
export interface ReviewListEntry {
  id: string;
  payload: ImportReview["payload"];
  created_at: Date;
}
export interface Attribution {
  item: DetailedVideo;
  entry: ReviewPart;
}
export type ResourceCandidates = BilibiliVideo[];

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
export type CheckResult = (
  | (Inspection & InterruptedInspection)
  | (InterruptedInspection & { available?: never })
) & { elapsedSeconds?: number };
export interface CheckEntry {
  index: number;
  key: string;
  result: CheckResult;
  checkedAt?: string;
}
