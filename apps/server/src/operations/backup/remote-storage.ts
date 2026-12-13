import { openSupabaseBucket } from "./supabase.js";

/** 对象名包含目录。list 只列指定目录，返回完整对象名。 */
export interface BackupStorage {
  readonly maxObjectBytes: number;
  put(object: string, body: Uint8Array<ArrayBuffer> | string): Promise<void>;
  get(object: string): Promise<ReadableStream<Uint8Array>>;
  list(directory: string): Promise<string[]>;
  remove(objects: string[]): Promise<void>;
}

/** 先校验选项，等本地归档完成后再连接远端。恢复校验只打开已有的桶。 */
export function configuredRemote(
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch,
) {
  switch (env.BACKUP_REMOTE) {
    case undefined:
    case "":
      return null;
    case "supabase":
      return (options: { createIfMissing: boolean }) =>
        openSupabaseBucket(env, fetcher, options);
    default:
      throw new Error(
        "Invalid BACKUP_REMOTE: leave it unset for local backups or use supabase",
      );
  }
}
