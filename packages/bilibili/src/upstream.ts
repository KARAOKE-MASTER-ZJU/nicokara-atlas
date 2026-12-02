// Bound each network request, including body reads, without shortening policy cooldowns.
export const UPSTREAM_TIMEOUT_MS = 15000;
export function fetchUpstream(
  url: Parameters<typeof fetch>[0],
  options: RequestInit = {},
  timeoutMs = UPSTREAM_TIMEOUT_MS,
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  signal.throwIfAborted();
  return fetch(url, { ...options, signal });
}
