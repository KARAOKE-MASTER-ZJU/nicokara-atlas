import { SourceAccess, robotsPolicy } from "./access-policy.js";
import type { RobotsPolicy } from "./access-policy.js";
import { requestSource } from "./request.js";
import { atomicJson, readResponseSnapshot } from "./snapshot-files.js";
import type { ResponseSnapshot } from "./snapshot-files.js";

// 单次外部请求或策略降级事件记录
interface HttpEvent {
  url: string;
  status?: number;
  collectedAt?: string;
  warning?: string;
  basis?: string;
}
// 请求选项（是否解析 JSON、是否为策略探测、是否忽略 TTL 缓存）
interface RequestOptions {
  json?: boolean;
  policyProbe?: boolean;
  force?: boolean;
}

// 带磁盘快照缓存与 robots.txt 访问策略校验的采集 HTTP 客户端
export class HttpClient {
  readonly events: HttpEvent[] = [];
  readonly access: SourceAccess;
  private readonly ttl: number;

  constructor(
    private readonly directory: string,
    { ttl = 86400000, delay = 1000 } = {},
  ) {
    this.ttl = ttl;
    this.access = new SourceAccess(delay);
  }

  /**
   * 请求外部元数据资源，命中有效磁盘缓存时直接返回原快照，否则发起条件请求并原子落盘
   * @param url 目标请求 URL
   * @param options 请求配置（解析格式、策略探测标记、是否强制刷新）
   * @returns 含响应内容、采集时间与缓存标记的快照
   */
  async request(
    url: string,
    options: RequestOptions & { json: false },
  ): Promise<ResponseSnapshot<string>>;
  async request<T = unknown>(
    url: string,
    options?: RequestOptions,
  ): Promise<ResponseSnapshot<T>>;
  async request(
    url: string,
    { json = true, policyProbe = false, force = false }: RequestOptions = {},
  ): Promise<ResponseSnapshot<unknown>> {
    // 校验域名白名单与 robots.txt 准入
    const target = new URL(url);
    this.access.checkSource(target, url, policyProbe);
    // 读取本地磁盘缓存，未过期且非强制刷新时直接命中
    const { file, cached } = await readResponseSnapshot<unknown>(
      this.directory,
      url,
    );
    if (!force && cached && Date.now() - cached.time < this.ttl)
      return { ...cached, cached: true };

    // 发起真实请求并在回调中处理 304 续期或新快照写入
    return requestSource(
      { url, origin: target.origin, access: this.access, policyProbe, cached },
      async (response) => {
        if (response.status === 304 && cached) {
          // 304 表示原内容未变化：仅刷新本地缓存时间，保留原 collectedAt 便于追溯出处
          cached.time = Date.now();
          await atomicJson(file, cached);
          return { ...cached, cached: true };
        }
        const text = await response.text();
        const data: unknown = json ? JSON.parse(text) : text;
        if (
          json &&
          data &&
          typeof data === "object" &&
          "error" in data &&
          data.error
        ) {
          throw new Error("API error: " + JSON.stringify(data.error));
        }
        const snapshot = {
          url,
          time: Date.now(),
          collectedAt: new Date().toISOString(),
          etag: response.headers.get("etag"),
          data,
        };
        await atomicJson(file, snapshot);
        this.events.push({
          url,
          status: response.status,
          collectedAt: snapshot.collectedAt,
        });
        return snapshot;
      },
    );
  }

  /**
   * 拉取并校验目标站点的 robots.txt，并将其策略注册到访问控制器
   * @param origin 站点 origin（如 https://api.fujiwarahaji.me）
   * @param options documentedApi 为 true 时，允许在 robots.txt 返回 HTML 时按公开文档降级为 /v4/ 白名单策略
   * @returns robots.txt 的响应快照
   */
  async verifyPolicy(origin: string, { documentedApi = false } = {}) {
    const response = await this.request(origin + "/robots.txt", {
      json: false,
      policyProbe: true,
    });
    let policy: RobotsPolicy;
    try {
      policy = robotsPolicy(response.data);
    } catch (error) {
      if (!documentedApi) throw error;
      // Fuji 站点的 robots.txt 返回 HTML；依据官方 llms.txt 仅授权访问 /v4/ 接口
      policy = {
        delay: 1000,
        allowed: (url) => new URL(url).pathname.startsWith("/v4/"),
      };
      this.events.push({
        url: response.url,
        warning: (error as Error).message,
        basis: "https://fujiwarahaji.me/llms.txt",
      });
    }
    this.access.policies.set(origin, policy);
    return response;
  }
}
