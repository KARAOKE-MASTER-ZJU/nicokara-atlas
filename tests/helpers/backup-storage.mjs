import assert from "node:assert/strict";
import { openSupabaseBucket } from "../../apps/server/dist/operations/backup/supabase.js";

export const remoteEnv = {
  BACKUP_REMOTE: "supabase",
  BACKUP_BUCKET: "bucket",
  SUPABASE_URL: "https://storage.example",
  SUPABASE_SERVICE_KEY: "fixture",
};

/** 用同一组 HTTP 假响应验证适配器和备份流程，不访问真实存储桶。 */
export function storageFetch(request, maxObjectBytes = 4096) {
  return async (url, options) => {
    const route = new URL(url);
    assert.equal(route.origin, remoteEnv.SUPABASE_URL);
    assert.equal(options.headers.Authorization, "Bearer fixture");
    if (route.pathname === "/storage/v1/bucket/bucket") {
      return Response.json({ public: false, file_size_limit: maxObjectBytes });
    }
    return request(route.pathname.slice("/storage/v1".length), options);
  };
}

export const testBucket = (fetcher) =>
  openSupabaseBucket(remoteEnv, fetcher, { createIfMissing: false });
