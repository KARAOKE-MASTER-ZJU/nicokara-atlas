import { setTimeout as sleep } from "node:timers/promises";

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

function readGroups(text: string): Group[] {
  const groups: Group[] = [];
  let group: Group = { agents: [], rules: [], delay: 0 };
  for (const line of text.split(/\r?\n/)) {
    const match = line.replace(/#.*/, "").match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    const directive = match[1].toLowerCase();
    const value = match[2];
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

function matchesPath(rule: Rule, path: string): boolean {
  const pattern = rule.value
    .split("*")
    .map((part) => part.replace(/[.+?^{}()|[\]\\]/g, "\\$&"))
    .join(".*")
    .replace(/\\\$$/, "$");
  return new RegExp("^" + pattern).test(path);
}

export function robotsPolicy(
  text: string,
  agent = "NicokaraAtlasMetadata",
): RobotsPolicy {
  if (/<html|<!doctype/i.test(text))
    throw new Error("robots.txt returned HTML; access policy unverified");
  const groups = readGroups(text);
  const name = agent.toLowerCase();
  const specific = groups.filter((group) =>
    group.agents.some((token) => token !== "*" && name.includes(token)),
  );
  const selected = specific.length
    ? specific
    : groups.filter((group) => group.agents.includes("*"));
  // More specific paths win. For equally specific Allow and Disallow, Allow wins.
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

export class SourceAccess {
  readonly policies = new Map<string, RobotsPolicy>();
  private lastStart = 0;
  private nextSlot = Promise.resolve();

  constructor(private readonly minimumDelay: number) {}

  checkSource(url: URL, original: string, policyProbe: boolean): void {
    if (url.protocol !== "https:" || !sourceHosts.has(url.hostname))
      throw new Error("Source URL outside allowlist");
    if (policyProbe) return;
    const policy = this.policies.get(url.origin);
    if (!policy) throw new Error("Access policy not verified: " + url.origin);
    if (!policy.allowed(original))
      throw new Error("robots.txt disallows " + original);
  }

  async waitForStart(origin: string): Promise<void> {
    // Space out request starts across this collector, including retries. A slow
    // response must not hold a slot after its request has started.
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
