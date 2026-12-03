import {
  AdaptiveSearchPolicy,
  createBilibiliClient,
  createSearchCache,
} from "@atlas/bilibili";
import type {
  BilibiliClient,
  SearchIo,
  SearchPolicyOptions,
  SearchQuery,
} from "@atlas/bilibili";
import type { DatabaseQuery } from "@/infra/db/database.js";
import { createSearchStorage, restoreSearchPolicy } from "./storage.js";

// API routes and background lookups share the same process-local cache and admission policy.
const cache = createSearchCache({ maxEntries: 100 });
export let bilibili: BilibiliClient = createBilibiliClient();

export function searchBilibili(
  input: SearchQuery,
  io: Omit<SearchIo, "cache">,
) {
  return bilibili.search(input, { cache, ...io });
}

export async function initializeSearchRuntime(
  pool: DatabaseQuery,
  options?: SearchPolicyOptions,
) {
  const saved = await restoreSearchPolicy(pool);
  const policy = new AdaptiveSearchPolicy({ ...options, ...saved });
  bilibili = createBilibiliClient({
    policy,
    storage: createSearchStorage(pool),
  });
}
