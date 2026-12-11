export interface RuntimeConfig {
  readonly mode: "isolated" | "ecs";
  readonly apiBase: "/api";
}

export const isolatedConfig: RuntimeConfig = {
  mode: "isolated",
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

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const response = await fetch("/src/runtime-config.json", {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (response.ok) return parseRuntimeConfig(await response.json());
  } catch {
    // Missing configuration never enables API access.
  }
  return isolatedConfig;
}
