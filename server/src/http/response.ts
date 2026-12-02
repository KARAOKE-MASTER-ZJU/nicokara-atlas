interface Failure {
  status?: number;
  message?: string;
  code?: string;
  name?: string;
  conflicts?: unknown;
}

export const json = (body: unknown, status=200, headers: Record<string, string>={}) => new Response(JSON.stringify(body), {
  status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}
});
export const badRequest = (message: string) => Object.assign(new Error(message), {status:400});

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try { return await request.json() as Record<string, unknown>; }
  catch { throw badRequest('请求必须是 JSON'); }
}

export function apiError(cause: unknown) {
  const error = cause as Failure;
  if (!error.status) console.error('API error:', error.code || error.name);
  return json({
    message:error.status ? error.message : '服务器暂时无法处理请求',
    code:error.status ? error.code : undefined,
    conflicts:error.status === 409 ? error.conflicts : undefined
  }, error.status || 500);
}

export function requestError(cause: unknown) {
  const error = cause as Failure;
  console.error('Request error:', error.code || error.name);
  return json({message:error.status ? error.message : '服务器暂时无法处理请求', code:error.code}, error.status || 500);
}
