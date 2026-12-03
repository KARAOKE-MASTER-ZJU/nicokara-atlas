import type { Actor } from "@/modules/accounts/model.js";
import type {
  BilibiliFailure,
  SearchResult,
  SourceInput,
  SourceItem,
} from "@atlas/bilibili";
import type { Job } from "@/infra/jobs/model.js";

// 资源搜索或导入失败的记录结构
export interface ResourceFailure extends BilibiliFailure {
  status?: number;
  attempts?: number;
  partialResult?: SearchResult;
  trackId?: string;
}

// 带有资源失败附加信息的错误对象
export type JobFailure = Error & ResourceFailure;

// 手动指定歌曲与视频链接的导入来源
export interface ManualSource {
  kind: "manual";
  input: string;
  urls: string[];
  trackId: string;
  versionId: string | null;
}

// 导入任务的分页与页内处理游标
export interface ImportCursor {
  page?: number;
  position?: number;
  items?: SourceItem[];
  finished?: boolean;
  sourceCursor?: string;
  nextSourceCursor?: string;
}

// 资源队列任务记录（搜索与导入共用同一张表）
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

// 明确包含导入来源信息的导入任务类型
export type ImportJob = ResourceJob & { source: SourceInput | ManualSource };
