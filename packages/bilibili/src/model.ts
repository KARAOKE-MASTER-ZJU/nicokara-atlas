import type { BilibiliRequestPolicy } from "./request-policy.js";

export type Fetcher = typeof fetch;
export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface SearchPolicyState {
  rejections: number;
  pausedUntil: number;
  lastFinishedAt: number;
}
export interface SearchPolicyOptions {
  now?: () => number;
  random?: () => number;
  sleep?: Wait;
  state?: SearchPolicyState;
  save?: (state: SearchPolicyState) => Promise<void>;
}
export interface RequestContext<T> {
  label: string;
  /** 有些业务错误需要原样返回给读取器，它们保留当前退避次数。 */
  isSuccess?: (result: T) => boolean;
}
export interface SearchAdmission {
  assertAvailable?(url: string, label: string): void;
  run<T>(
    operation: () => T | Promise<T>,
    signal: AbortSignal | undefined,
    url: string,
    context?: RequestContext<T>,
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
  signal?: AbortSignal;
}
export interface SourceQuery {
  kind?: string | null;
  input?: string | null;
  page?: number | string | null;
  after?: string;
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
}
export interface BilibiliFailure {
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
  /** 列表自带的分 P 编号（cid）：拿来和库里比，判断这个视频收全了没有 */
  cids?: number[];
  /** 列表只给分 P 数时的条数（收藏夹的 page），和库里这个 BV 的记录数比 */
  partCount?: number;
}
export interface SourcePage {
  /** 来源自身的标题，与列表中每个视频的标题分开。 */
  title?: string;
  page: number;
  items: SourceItem[];
  finished: boolean;
  total: number | null;
  nextSourceCursor?: string;
}
export type SourceResult = Partial<SourcePage> & BilibiliFailure;
/** 一次读全的合集：items 缺失表示读不全，调用方退回逐页读列表 */
export interface SeasonCollection {
  items?: SourceItem[];
  title?: string;
  /** 用来读详情的那一个合集成员，下次直接用它 */
  anchor?: string;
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
  // 合集面板：整个合集的分节和每一集，每集自带完整分 P
  ugc_season?: {
    id?: number | string;
    title?: string;
    ep_count?: number;
    sections?: {
      episodes?: {
        bvid?: string;
        title?: string;
        pages?: { cid?: number | string; page?: number }[];
      }[];
    }[];
  };
}
export interface VideoResponse {
  code: number;
  data?: VideoView | null;
}
export interface VideoDetailsOptions {
  allowUnavailable?: boolean;
  signal?: AbortSignal;
  /** false：不排队、不计入按路径限速 */
  limited?: boolean;
  timeoutMs?: number;
}
export interface UserCard {
  mid: string;
  name: string;
  sign: string;
  level: number;
}
export interface BilibiliClient {
  policy: BilibiliRequestPolicy;
  search(
    input: SearchQuery,
    io: SearchIo,
  ): Promise<BilibiliResult<SearchResult>>;
  readCollection(
    input: CollectionQuery,
  ): Promise<BilibiliResult<CollectionResult>>;
  readSourcePage(input: SourceQuery): Promise<BilibiliResult<SourceResult>>;
  readSourceTitle(
    kind: Exclude<SourceKind, "video">,
    input: string,
    signal?: AbortSignal,
  ): Promise<string | undefined>;
  readSeasonCollection(query: {
    input: string;
    anchor?: string;
    signal?: AbortSignal;
  }): Promise<SeasonCollection>;
  videoDetails(
    id: string,
    options?: VideoDetailsOptions,
  ): Promise<VideoResponse>;
  readUserCard(mid: string, signal?: AbortSignal): Promise<UserCard | null>;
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
