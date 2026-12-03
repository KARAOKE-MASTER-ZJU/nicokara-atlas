import { SourceAccess, robotsPolicy } from "./access-policy.js";
import type { RobotsPolicy } from "./access-policy.js";
import { requestSource } from "./request.js";
import { atomicJson, readResponseSnapshot } from "./snapshot-files.js";
import type { ResponseSnapshot } from "./snapshot-files.js";

interface HttpEvent {
  url: string;
  status?: number;
  collectedAt?: string;
  warning?: string;
  basis?: string;
}
interface RequestOptions {
  json?: boolean;
  policyProbe?: boolean;
  force?: boolean;
}

/** 为采集请求保存磁盘快照，并执行站点访问规则。命中仍有效的缓存时直接返回原始响应及其采集时间。 */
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
    const target = new URL(url);
    this.access.checkSource(target, url, policyProbe);
    const { file, cached } = await readResponseSnapshot<unknown>(
      this.directory,
      url,
    );
    if (!force && cached && Date.now() - cached.time < this.ttl)
      return { ...cached, cached: true };

    return requestSource(
      { url, origin: target.origin, access: this.access, policyProbe, cached },
      async (response) => {
        if (response.status === 304 && cached) {
          // 304 表示原内容仍有效，只更新缓存时间，保留原采集时间以便追溯出处。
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
      // Fuji serves HTML for robots.txt. Its published guidance authorizes the v4 API.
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
