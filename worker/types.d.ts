import type {ResponseCache} from '@atlas/bilibili';

declare global {
  interface CacheStorage {
    readonly default: ResponseCache;
  }
}

export interface Handler {
  fetch(request: Request, env: {ASSETS: {fetch(request: Request): Promise<Response>}}, context: {
    waitUntil(promise: Promise<unknown>): void;
  }): Promise<Response>;
}

export interface RedirectHandler {
  fetch(request: Request): Response;
}
