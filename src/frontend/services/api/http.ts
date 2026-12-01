export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

interface ApiRequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT'
  readonly body?: unknown
  readonly timeout?: number
  readonly cache?: RequestCache
}

export async function apiRequest(path: string, options: ApiRequestOptions = {}): Promise<unknown> {
  const response = await fetch('/api' + path, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: options.body === undefined ? undefined : {'Content-Type': 'application/json'},
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
    cache: options.cache,
    signal: AbortSignal.timeout(options.timeout ?? 15000),
  })
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new ApiError('服务器响应不完整，请重试', response.status, 'INVALID_RESPONSE')
  }
  if (!response.ok) {
    const record = isRecord(data) ? data : {}
    throw new ApiError(
      typeof record.message === 'string' ? record.message : '请求未成功（' + response.status + '）',
      response.status,
      typeof record.code === 'string' ? record.code : undefined,
    )
  }
  return data
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
