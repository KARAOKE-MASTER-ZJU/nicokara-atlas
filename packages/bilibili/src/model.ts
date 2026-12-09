import type { AdaptiveSearchPolicy } from "./search-policy.js";

export type Fetcher = typeof fetch;
export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;
export type Admission = <T>(operation: () => T | Promise<T>) => T | Promise<T>;

export interface SearchPolicyState {
  recent: boolean[];
  tier: number;
  successStreak: number;
  rejectionStreak: number;
  cooldownUntil: number;
  lastFinishedAt: number;
}
export interface SearchPolicySnapshot extends SearchPolicyState {
  intervalSeconds: number[];
  rejected: number;
  samples: number;
  rejectionRate: number;
}
export interface SearchPolicyOptions {
  now?: () => number;
  random?: () => number;
  sleep?: Wait;
  state?: Partial<SearchPolicyState>;
  save?: (state: SearchPolicySnapshot) => Promise<void>;
}
export interface SearchAdmission {
  run<T>(operation: () => T | Promise<T>, signal?: AbortSignal): Promise<T>;
  runConcurrent?<T>(
    operation: () => T | Promise<T>,
    signal?: AbortSignal,
    options?: { maxConcurrency?: number },
  ): Promise<T>;
}
export interface SearchStorage {
  get(key: string): Promise<unknown>;
  put(key: string, data: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface BilibiliResult<T> {
  status: number;
  headers: Record<string, string>;
  body: T;
}
export interface SearchCache {
  match(key: string): Promise<SearchResult | null | undefined>;
  put(key: string, result: BilibiliResult<SearchResult>): Promise<void>;
}
export interface SearchIo {
  cache: SearchCache;
  waitUntil(promise: Promise<unknown>): void;
}
export interface SearchQuery {
  keyword?: string | null;
  refresh?: boolean;
  // 只搜两个常用后缀的第 1 页，不读视频详情（交互式查找用）
  quick?: boolean;
  cacheKey?: string;
  signal?: AbortSignal;
}
export interface CollectionQuery {
  url?: string | null;
  bulk?: boolean;
  manual?: boolean;
  signal?: AbortSignal;
}
export interface SourceQuery {
  kind?: string | null;
  input?: string | null;
  page?: number | string | null;
  after?: string;
  metadata?: boolean;
  signal?: AbortSignal;
}

export interface BilibiliPart {
  page: number;
  // B 站给每个分 P 的固定编号：增删分 P、调整顺序时 page 会变，cid 不变
  cid?: number;
  part?: string;
  duration?: number | string;
}
export interface VideoWeightMetadata {
  version: string;
  favorites: number;
  publishedDate: number | null;
  songCount: number;
  calculatedAt: string;
}
export interface Weighted {
  videoWeight: number;
  weightMetadata: VideoWeightMetadata;
}
export interface VideoWeightInput {
  play?: number;
  favorites?: number;
  publishedDate?: number | null;
  parts?: readonly Pick<BilibiliPart, "part">[];
}
export interface BilibiliVideo extends VideoWeightInput {
  bvid: string;
  title: string;
  author?: string;
  uploaderId?: string | number | null;
  duration?: number | string;
  url?: string;
  parts?: BilibiliPart[];
  tags?: string[];
  tag?: string;
  description?: string;
  metadataComplete?: boolean;
  metadataError?: string;
  videoWeight?: number;
  weightMetadata?: VideoWeightMetadata;
}
export type DetailedVideo = BilibiliVideo & { parts: BilibiliPart[] };
export interface SearchResult {
  success: boolean;
  items?: BilibiliVideo[];
  incomplete?: boolean;
  searchRejected?: boolean;
  message?: string;
  keyword?: string;
  source?: string;
  failedBvids?: string[];
  searchStrategy?: SearchPolicySnapshot;
}
export interface BilibiliFailure {
  apiCode?: number;
  hasVoucher?: boolean;
  message?: string;
  code?: string;
  stage?: string;
  httpStatus?: number;
  upstreamCode?: number;
  retryable?: boolean;
  searchRejected?: boolean;
}
export interface CollectionResult extends BilibiliFailure {
  item?: DetailedVideo;
}
export type SourceKind =
  "video" | "favorite" | "uploader" | "series" | "season";
export interface SourceInput {
  kind: SourceKind;
  input: string;
}
export interface SourceItem {
  bvid?: string;
  title?: string;
  sourceSignature?: string;
  unavailable?: boolean;
  url?: string;
}
export interface SourcePage {
  page: number;
  items: SourceItem[];
  finished: boolean;
  total: number | null;
  nextSourceCursor?: string;
}
export interface SourceResult extends Partial<SourcePage>, BilibiliFailure {
  sourceInfo?: {
    title: string;
    ownerName: string;
    ownerId: string;
    kind: SourceKind;
    count: number | null;
    collectedAt: string;
  };
}
export interface VideoView {
  state?: number;
  bvid?: string;
  aid?: number | string;
  videos?: number | string;
  duration?: number;
  desc?: string;
  owner?: { mid?: string | number; name?: string };
  title?: string;
  pubdate?: number;
  stat?: { favorite?: number | null; view?: number };
  pages?: (BilibiliPart & { cid: string | number })[];
}
export interface VideoResponse {
  code: number;
  data?: VideoView | null;
}
export interface ReaderOptions {
  fetcher?: Fetcher;
  signal?: AbortSignal;
  run?: Admission;
  timeoutMs?: number;
  now?: () => number;
}
export interface BilibiliClient {
  policy: AdaptiveSearchPolicy;
  search(
    input: SearchQuery,
    io: SearchIo,
  ): Promise<BilibiliResult<SearchResult>>;
  readCollection(
    input: CollectionQuery,
    fetcher?: Fetcher,
    options?: { policy?: SearchAdmission },
  ): Promise<BilibiliResult<CollectionResult>>;
  readSourcePage(
    input: SourceQuery,
    options?: { fetcher?: Fetcher; policy?: SearchAdmission },
  ): Promise<BilibiliResult<SourceResult>>;
  enrichSearchCandidate(
    item: BilibiliVideo,
    cookie?: string,
    signal?: AbortSignal,
  ): Promise<BilibiliVideo>;
  fetch(request: Request, io: SearchIo): Promise<Response | null>;
}
export type BilibiliError = Error & BilibiliFailure;
export interface WbiImages {
  img_url?: string;
  sub_url?: string;
}
export interface VisitorFingerprint {
  b_3?: string;
  b_4?: string;
}
export interface UpstreamEnvelope<T> {
  code: number;
  message?: string;
  data: T;
}
