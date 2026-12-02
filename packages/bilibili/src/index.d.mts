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
  runConcurrent?<T>(operation: () => T | Promise<T>, signal?: AbortSignal, options?: {maxConcurrency?: number}): Promise<T>;
}
export class AdaptiveSearchPolicy implements SearchAdmission {
  constructor(options?: SearchPolicyOptions);
  snapshot(): SearchPolicySnapshot;
  resetFailures(): Promise<void>;
  run<T>(operation: () => T | Promise<T>, signal?: AbortSignal): Promise<T>;
  runConcurrent<T>(operation: () => T | Promise<T>, signal?: AbortSignal, options?: {maxConcurrency?: number}): Promise<T>;
  record(success: boolean | null): Promise<void>;
}
export function rejectionTier(recent: readonly boolean[]): number;
export const abortableSleep: Wait;

export interface SearchStorage {
  get(key: string): Promise<unknown>;
  put(key: string, data: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface ResponseCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}
export interface SearchIo {
  cache: ResponseCache;
  waitUntil(promise: Promise<unknown>): void;
}
export function createResponseCache(options?: {maxEntries?: number; pruneExpired?: boolean}): ResponseCache;

export interface BilibiliPart {
  page: number;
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
  parts?: readonly Pick<BilibiliPart, 'part'>[];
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
export type DetailedVideo = BilibiliVideo & {parts: BilibiliPart[]};
export interface SearchResult {
  success: boolean;
  items?: BilibiliVideo[];
  incomplete?: boolean;
  searchRejected?: boolean;
  message?: string;
}
export interface BilibiliFailure {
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
export type SourceKind = 'video' | 'favorite' | 'uploader' | 'series' | 'season';
export interface SourceInput {kind: SourceKind; input: string}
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
export interface VideoView {
  state?: number;
  title?: string;
  pubdate?: number;
  stat?: {favorite?: number | null; view?: number};
  pages?: (BilibiliPart & {cid: string | number})[];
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
export function createVideoReader(options?: ReaderOptions): {
  details(id: string, options?: {allowUnavailable?: boolean}): Promise<VideoResponse>;
  get<T = unknown>(url: string, label: string, options?: {cookie?: string; anonymousNav?: boolean; allowedCodes?: number[]}): Promise<T>;
};
export interface BilibiliClient {
  policy: AdaptiveSearchPolicy;
  readCollection(request: Request, fetcher?: Fetcher, options?: {policy?: SearchAdmission}): Promise<Response>;
  readSourcePage(request: Request, options?: {fetcher?: Fetcher; policy?: SearchAdmission}): Promise<Response>;
  enrichSearchCandidate(item: BilibiliVideo, cookie?: string, signal?: AbortSignal): Promise<BilibiliVideo>;
  fetch(request: Request, io: SearchIo): Promise<Response | null>;
}
export function createBilibiliClient(options?: {policy?: AdaptiveSearchPolicy; storage?: SearchStorage}): BilibiliClient;
export function detectImportSource(input: string): SourceInput;
export function parseImportSource(kind: 'video', input: string): {url: string};
export function parseImportSource(kind: string, input: string): {url?: string; mid?: string; media_id?: string; season_id?: string; series_id?: string};
export function signSourceQuery(params: Record<string, unknown>, images: {img_url: string; sub_url: string}, now?: number): string;
export function waitForNextSearchPage(signal?: AbortSignal, options?: {random?: () => number; sleep?: Wait}): Promise<number>;
export function readSearchPage<T>(data: {result?: T[]; numPages?: number}, page: number): {rows: T[]; finished: boolean};
export function enrichVideoDuration(item: BilibiliVideo, cookie?: string, signal?: AbortSignal): Promise<BilibiliVideo>;
export const fetchUpstream: Fetcher;
export const WEIGHT_VERSION: string;
export function countCollectionSongs(parts?: readonly Pick<BilibiliPart, 'part'>[]): number;
export function calculateVideoWeight(play: unknown, favorites: unknown, publishedDate: unknown, now?: number, songCount?: number): number;
export function applyVideoWeight<T extends VideoWeightInput>(item: T, now?: number, songCount?: number): T & Weighted;
export function buildVisitorCookie(cookies: string[], readFinger: (cookie: string) => Promise<{b_3?: string; b_4?: string} | null>): Promise<string>;
