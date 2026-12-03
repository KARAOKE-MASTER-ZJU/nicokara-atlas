import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { atomicJson } from "@/modules/metadata/collection/snapshot-files.js";
import { key } from "@/modules/metadata/identity.js";
import type {
  Cached,
  Credit,
  DirectoryRow,
  FujiEndpoint,
  FujiId,
  MusicDetail,
  ResponseData,
  Taxonomy,
} from "./types.js";

type Payload = ResponseData[FujiEndpoint];
type RequestId = FujiId | null;
type RequestOptions = { cacheOnly?: boolean; refresh?: boolean };
// Fuji 客户端配置（限流间隔、离线模式、缓存有效期、taxonomy 校验函数）
interface FujiOptions {
  delay?: number;
  offline?: boolean;
  ttl?: number;
  acceptTaxonomy?: (row: Taxonomy, id: RequestId) => boolean;
}

/**
 * 拼装 Fuji v4 API 请求地址
 * @param kind 接口类型（list / music / tax）
 * @param id 列表类型或实体数字 ID
 * @returns 完整的 v4 API URL
 */
export function apiUrl(kind: FujiEndpoint, id: RequestId) {
  return (
    "https://api.fujiwarahaji.me/v4/" +
    (kind === "list" ? "list?type=" + id : kind + "?id=" + id)
  );
}

function discWithTracks(row: Taxonomy, id: RequestId) {
  return (
    row.type === "disc" &&
    String(row.tax_id) === String(id) &&
    Array.isArray(row.song ?? row.music)
  );
}

/**
 * 校验 tax 接口返回是否为合法的 disc / live / unit 记录且 ID 匹配
 * @param row tax 接口返回体
 * @param id 请求的 tax_id
 * @returns 是否通过校验
 */
export function sourceTaxonomy(row: Taxonomy, id: RequestId) {
  return (
    ["disc", "live", "unit"].includes(row.type) &&
    String(row.tax_id) === String(id)
  );
}

function retryDelay(header: string | null, attempt: number) {
  if (!header) return 1000 * 2 ** attempt;
  const wait = /^\d+(\.\d+)?$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Math.max(0, Number.isFinite(wait) ? wait : 1000);
}
class ResponseError extends Error {
  constructor(
    message: string,
    readonly terminal = true,
    readonly status?: number,
  ) {
    super(message);
  }
}

// Fuji v4 API 采集客户端：支持内存去重、多级历史磁盘缓存复用、限流、重试与反爬熔断（写 STOP.json）
export class FujiClient {
  readonly delay: number;
  readonly offline: boolean;
  readonly ttl: number;
  private lastStart = 0;
  blocked = false;
  private readonly memo = new Map<string, Cached<Payload>>();
  private readonly inflight = new Map<
    string,
    Promise<Cached<Payload> | null>
  >();
  readonly stats = {
    calls: { list: 0, tax: 0, music: 0 },
    cacheHits: { list: 0, tax: 0, music: 0 },
    deduplicated: 0,
  };
  constructor(
    readonly out: string,
    private readonly options: FujiOptions = {},
  ) {
    this.delay = options.delay ?? 1000;
    this.ttl = options.ttl ?? 7 * 86400000;
    this.offline = options.offline ?? false;
    if (!Number.isFinite(this.delay) || this.delay < 0)
      throw Error("Invalid delay");
    if (!Number.isFinite(this.ttl) || this.ttl < 0)
      throw Error("Invalid cache TTL");
  }
  /**
   * 等待至满足最小请求间隔后推进时间戳
   */
  async waitForRequestSlot() {
    await sleep(Math.max(0, this.lastStart + this.delay - Date.now()));
    this.lastStart = Date.now();
  }
  private valid(data: Payload | null, kind: FujiEndpoint, id: RequestId) {
    if (kind === "list")
      return (
        Array.isArray(data) &&
        data.every(
          (row) =>
            row.name &&
            (id === "music"
              ? (row as DirectoryRow).song_id != null
              : (row as Credit).tax_id != null),
        )
      );
    if (kind === "tax")
      return (
        !!data &&
        (this.options.acceptTaxonomy ?? discWithTracks)(data as Taxonomy, id)
      );
    const song = data as MusicDetail | null;
    return song?.type === "music" && String(song.song_id) === String(id);
  }
  private async cached(kind: FujiEndpoint, id: RequestId, url: string) {
    const raw = join(this.out, "raw", kind + "-" + id + ".json");
    const paths = [
      raw,
      resolve("outputs/song-metadata/cache", key(url) + ".json"),
    ];
    // 历史 disc 快照保留了完整原始响应，可复用；但历史 music 文件是裁剪投影，不可替代完整上游响应
    if (kind === "tax")
      paths.push(resolve("outputs/idolmaster-full/disc-" + id + ".json"));
    for (const file of paths) {
      let snapshot: Cached<Payload>;
      try {
        snapshot = JSON.parse(await readFile(file, "utf8"));
      } catch (error) {
        if (
          error instanceof SyntaxError ||
          (error as NodeJS.ErrnoException).code === "ENOENT"
        )
          continue;
        throw error;
      }
      if (
        snapshot.url !== url ||
        !this.valid(snapshot.data, kind, id) ||
        !Number.isFinite(snapshot.time) ||
        !(Date.now() - snapshot.time < this.ttl)
      )
        continue;
      this.stats.cacheHits[kind]++;
      if (file !== raw) await atomicJson(raw, snapshot);
      return snapshot;
    }
    return null;
  }
  /**
   * 读取或拉取指定 Fuji v4 资源（自动合并并发在途请求与进程内缓存）
   * @param kind 接口类型（list / music / tax）
   * @param id 列表类型或实体 ID
   * @param options 是否仅读缓存或强制刷新
   * @returns 含采集时间与响应体的缓存快照；离线或 cacheOnly 未命中时返回 null
   */
  get(
    kind: "list",
    id: "music",
    options?: RequestOptions,
  ): Promise<Cached<DirectoryRow[]> | null>;
  get(
    kind: "list",
    id: "disc",
    options?: RequestOptions,
  ): Promise<Cached<Credit[]> | null>;
  get<K extends "music" | "tax">(
    kind: K,
    id: RequestId,
    options?: RequestOptions,
  ): Promise<Cached<ResponseData[K]> | null>;
  get(
    kind: FujiEndpoint,
    id: RequestId,
    options?: RequestOptions,
  ): Promise<Cached<Payload> | null>;
  async get(
    kind: FujiEndpoint,
    id: RequestId,
    { cacheOnly = false, refresh = false }: RequestOptions = {},
  ) {
    // 复用相同参数的在途 Promise，避免并发重复请求
    const token = kind + "-" + id + "-" + cacheOnly;
    const pending = this.inflight.get(token);
    if (pending) {
      this.stats.deduplicated++;
      return pending;
    }
    const task = this.load(kind, id, cacheOnly, refresh);
    this.inflight.set(token, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(token);
    }
  }
  private async load(
    kind: FujiEndpoint,
    id: RequestId,
    cacheOnly: boolean,
    refresh: boolean,
  ) {
    // 仅允许调用已文档化的 v4 端点和合法参数格式
    if (
      !["list", "tax", "music"].includes(kind) ||
      (kind === "list"
        ? !["disc", "music"].includes(String(id))
        : !/^\d+$/.test(String(id)))
    )
      throw Error("Undocumented request");
    // 依次检查进程内缓存、本地磁盘缓存，未命中且允许联网时再请求上游
    const token = kind + "-" + id;
    const previous = this.memo.get(token);
    if (previous) {
      this.stats.deduplicated++;
      return previous;
    }
    const url = apiUrl(kind, id);
    await mkdir(join(this.out, "raw"), { recursive: true });
    let result =
      refresh && !this.offline ? null : await this.cached(kind, id, url);
    if (!result) {
      if (cacheOnly || this.offline) return null;
      if (this.blocked) throw Error("Access stopped after challenge/403");
      result = await this.fetchWithRetry(kind, id, url);
    }
    this.memo.set(token, result);
    return result;
  }
  private async logAttempt(event: {
    url: string;
    status: number | null;
    attempt: number;
    error?: string;
  }) {
    await appendFile(
      join(this.out, "http-events.jsonl"),
      JSON.stringify({ ...event, at: new Date().toISOString() }) + "\n",
    );
  }
  private async fetchWithRetry(kind: FujiEndpoint, id: RequestId, url: string) {
    for (let attempt = 0; ; attempt++) {
      await this.waitForRequestSlot();
      this.stats.calls[kind]++;
      let status: number | null = null;
      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "NicokaraAtlasMetadata/1.0 (metadata only)",
            Accept: "*/*",
          },
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        });
        status = response.status;
        const body = await response.text();
        await this.logAttempt({ url, status, attempt });
        const raw = {
          url,
          status,
          headers: Object.fromEntries(response.headers),
          body,
        };
        const file = join(this.out, "raw", kind + "-" + id);
        // 遇到 403 或反爬人机校验立即落盘 STOP.json 并熔断，禁止继续轰炸站点
        if (
          status === 403 ||
          /captcha|cf-chl-|verify you are human|验证码/i.test(body)
        ) {
          await atomicJson(file + "-challenge.json", raw);
          this.blocked = true;
          await atomicJson(join(this.out, "STOP.json"), {
            url,
            status,
            reason: "challenge_or_403",
            at: new Date().toISOString(),
          });
          throw new ResponseError("challenge_or_403", true, status);
        }
        // 429 或 5xx 最多重试 2 次
        if (attempt < 2 && (status === 429 || status >= 500)) {
          await sleep(retryDelay(response.headers.get("retry-after"), attempt));
          continue;
        }
        if (!response.ok) {
          await atomicJson(file + "-error.json", raw);
          throw new ResponseError("HTTP " + status, true, status);
        }
        return await this.storeResponse(kind, id, raw, file);
      } catch (error) {
        await this.logAttempt({
          url,
          status,
          attempt,
          error: (error as Error).message,
        });
        if (attempt === 2 || (error instanceof ResponseError && error.terminal))
          throw error;
        await sleep(1000 * 2 ** attempt);
      }
    }
  }
  private async storeResponse(
    kind: FujiEndpoint,
    id: RequestId,
    raw: {
      url: string;
      status: number;
      headers: Record<string, string>;
      body: string;
    },
    file: string,
  ): Promise<Cached<Payload>> {
    // 解析 JSON 并校验响应体结构与请求 ID 一致后原子落盘
    let data: Payload;
    try {
      data = JSON.parse(raw.body);
    } catch {
      await atomicJson(file + "-invalid.json", raw);
      throw new ResponseError(
        "Invalid/empty JSON",
        raw.body.trim() === "",
        raw.status,
      );
    }
    if (!this.valid(data, kind, id))
      throw new ResponseError("Invalid response identity/schema");
    const result = {
      url: raw.url,
      time: Date.now(),
      collectedAt: new Date().toISOString(),
      status: raw.status,
      headers: raw.headers,
      data,
    };
    await atomicJson(file + ".json", result);
    return result;
  }
}
