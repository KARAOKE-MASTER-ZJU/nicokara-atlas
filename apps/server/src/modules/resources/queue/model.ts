import type { Actor } from "../../../domains/accounts/model.js";
import type {
  BilibiliFailure,
  SearchResult,
  SourceInput,
  SourceItem,
} from "@atlas/bilibili";
import type { Job } from "../../../infra/jobs/model.js";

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
