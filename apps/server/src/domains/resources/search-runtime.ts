import * as repository from "./search-runtime-repository.js";
import type {
  BilibiliClient,
  SearchQuery,
  SearchIo,
  SearchPolicyOptions,
} from "@atlas/bilibili";
import type { DatabaseQuery } from "../../db/database.js";
import {
  AdaptiveSearchPolicy,
  createBilibiliClient,
  createSearchCache,
} from "@atlas/bilibili";

const cache = createSearchCache({ maxEntries: 100 });
export let bilibili: BilibiliClient = createBilibiliClient();
export const searchPolicyStatus = () => bilibili.policy.snapshot();
export const searchBilibili = (
  input: SearchQuery,
  io: Omit<SearchIo, "cache">,
) => bilibili.search(input, { cache, ...io });
// Upstream descriptions can contain NUL; PostgreSQL jsonb rejects it.
// Keep valid Unicode, including supplementary characters and literal escapes.
export function serializeSearchJson(data: unknown) {
  return JSON.stringify(data, (_key, value) =>
    typeof value === "string"
      ? value.toWellFormed().replace(/\u0000/g, "")
      : value,
  );
}
export async function initializeSearchRuntime(
  pool: DatabaseQuery,
  policyOptions?: SearchPolicyOptions,
) {
  await repository.initializeSchema(pool);
  const state = (await repository.loadState(pool)).rows[0]?.data;
  const policy = new AdaptiveSearchPolicy({
    ...policyOptions,
    state,
    save: async (data) => {
      await repository.saveState(pool, [JSON.stringify(data)]);
    },
  });
  const storage: import("@atlas/bilibili").SearchStorage = {
    get: async (key) => (await repository.loadCache(pool, [key])).rows[0]?.data,
    put: async (key, data) => {
      await repository.saveCache(pool, [key, serializeSearchJson(data)]);
    },
    delete: async (key) => {
      await repository.deleteCache(pool, [key]);
    },
  };
  bilibili = createBilibiliClient({ policy, storage });
}
