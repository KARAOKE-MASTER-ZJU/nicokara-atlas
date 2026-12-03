import { setTimeout as sleep } from "node:timers/promises";

// 解析后的 robots.txt 访问策略（含最小抓取间隔与路径准入判断）
export interface RobotsPolicy {
  delay: number;
  allowed(url: string): boolean;
}

interface Rule {
  allow: boolean;
  value: string;
}
interface Group {
  agents: string[];
  rules: Rule[];
  delay: number;
}

/**
 * 解析 robots.txt 文本中的 User-Agent 分组及其规则
 * @param text robots.txt 原始文本
 * @returns 分组规则列表
 */
function readGroups(text: string): Group[] {
  const groups: Group[] = [];
  let group: Group = { agents: [], rules: [], delay: 0 };
  for (const line of text.split(/\r?\n/)) {
    const match = line.replace(/#.*/, "").match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    const directive = match[1].toLowerCase();
    const value = match[2];
    // 遇到新 User-Agent 且当前分组已有规则或延时时，切分出新分组
    if (directive === "user-agent") {
      if (group.rules.length || group.delay) {
        groups.push(group);
        group = { agents: [], rules: [], delay: 0 };
      }
      group.agents.push(value.toLowerCase());
    } else if ((directive === "allow" || directive === "disallow") && value) {
      group.rules.push({ allow: directive === "allow", value });
    } else if (directive === "crawl-delay") {
      group.delay = Number(value) * 1000;
    }
  }
  groups.push(group);
  return groups;
}

/**
 * 判断单条 robots 路径模式（支持 * 与行尾 $）是否命中目标路径
 * @param rule robots 规则项
 * @param path URL 路径与查询串
 * @returns 是否匹配
 */
function matchesPath(rule: Rule, path: string): boolean {
  const pattern = rule.value
    .split("*")
    .map((part) => part.replace(/[.+?^{}()|[\]\\]/g, "\\$&"))
    .join(".*")
    .replace(/\\\$$/, "$");
  return new RegExp("^" + pattern).test(path);
}

/**
 * 解析 robots.txt 并生成针对指定 User-Agent 的访问策略
 * @param text robots.txt 响应正文
 * @param agent 采集器 User-Agent 名称
 * @returns 包含抓取间隔与 URL 检查函数的策略对象
 */
export function robotsPolicy(
  text: string,
  agent = "NicokaraAtlasMetadata",
): RobotsPolicy {
  // 返回 HTML 说明被拦截或落到了错误页，拒绝视为有效策略
  if (/<html|<!doctype/i.test(text))
    throw new Error("robots.txt returned HTML; access policy unverified");
  const groups = readGroups(text);
  const name = agent.toLowerCase();
  // 优先选用命中当前 User-Agent 的专属分组，否则回退到通配符 * 分组
  const specific = groups.filter((group) =>
    group.agents.some((token) => token !== "*" && name.includes(token)),
  );
  const selected = specific.length
    ? specific
    : groups.filter((group) => group.agents.includes("*"));
  // 按路径长度降序排序：更具体的规则优先；长度相同时 Allow 优先于 Disallow
  const rules = selected
    .flatMap((group) => group.rules)
    .sort(
      (a, b) =>
        b.value.length - a.value.length || Number(b.allow) - Number(a.allow),
    );
  return {
    delay: Math.max(1000, ...selected.map((group) => group.delay || 0)),
    allowed(url) {
      const target = new URL(url);
      return (
        rules.find((rule) => matchesPath(rule, target.pathname + target.search))
          ?.allow ?? true
      );
    },
  };
}

// 允许采集器访问的外部元数据域名白名单
const sourceHosts = new Set([
  "llwiki.org",
  "bandori.miraheze.org",
  "api.fujiwarahaji.me",
  "fujiwarahaji.me",
  "bestdori.com",
  "bdon.moe",
  "metadata.bdon.moe",
  "zh.moegirl.org.cn",
]);

// 来源访问控制器：校验域名白名单、robots.txt 权限并串行限流请求发起时间
export class SourceAccess {
  readonly policies = new Map<string, RobotsPolicy>();
  private lastStart = 0;
  private nextSlot = Promise.resolve();

  constructor(private readonly minimumDelay: number) {}

  /**
   * 校验目标 URL 是否在 HTTPS 白名单内且通过该站点的 robots.txt 检查
   * @param url 解析后的目标 URL
   * @param original 原始 URL 字符串
   * @param policyProbe 是否为探测 robots.txt 本身的请求
   */
  checkSource(url: URL, original: string, policyProbe: boolean): void {
    if (url.protocol !== "https:" || !sourceHosts.has(url.hostname))
      throw new Error("Source URL outside allowlist");
    if (policyProbe) return;
    const policy = this.policies.get(url.origin);
    if (!policy) throw new Error("Access policy not verified: " + url.origin);
    if (!policy.allowed(original))
      throw new Error("robots.txt disallows " + original);
  }

  /**
   * 按全局最小间隔与站点 crawl-delay 排队等待下一个请求发起槽位
   * @param origin 目标站点 origin
   */
  async waitForStart(origin: string): Promise<void> {
    // 仅串行化请求“发起时刻”（含重试），慢响应发出后不继续占用槽位
    const slot = this.nextSlot.then(async () => {
      const interval = Math.max(
        this.minimumDelay,
        this.policies.get(origin)?.delay || 0,
      );
      await sleep(Math.max(0, this.lastStart + interval - Date.now()));
      this.lastStart = Date.now();
    });
    this.nextSlot = slot.catch(() => {});
    await slot;
  }
}
