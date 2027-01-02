export interface RuntimeConfig {
  readonly mode: "isolated" | "ecs";
  readonly apiBase: "/api";
}

const connectedConfig: RuntimeConfig = {
  mode: "ecs",
  apiBase: "/api",
};

export function parseRuntimeConfig(value: unknown): RuntimeConfig {
  if (
    !value ||
    typeof value !== "object" ||
    !("mode" in value) ||
    !("apiBase" in value) ||
    (value.mode !== "ecs" && value.mode !== "isolated") ||
    value.apiBase !== "/api"
  ) {
    throw new Error("站点配置格式不正确");
  }
  return { mode: value.mode, apiBase: value.apiBase };
}

/** 只有本地开发服务明确返回隔离模式时才浏览示例曲库，读不到配置时一律按联网处理 */
export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const response = await fetch("/src/runtime-config.json", {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (response.ok) return parseRuntimeConfig(await response.json());
  } catch {
    // 服务器慢或断线时继续联网载入，失败由曲库自己提示
  }
  return connectedConfig;
}
