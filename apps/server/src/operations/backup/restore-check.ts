import { open, readFile } from "node:fs/promises";
import { createPool } from "@/infra/db/database.js";
import path from "node:path";
import { localBackups } from "./backup.js";
import { configuredRemote } from "./remote-storage.js";
import { databaseEnvironment, runPostgresTool } from "./postgres-tools.js";
import {
  type BackupSource,
  remoteBackupStatus,
  withBackupDump,
} from "./backup-restore.js";

const comparedTables = [
  "schema_migrations",
  "songs",
  "videos",
  "categories",
  "uploaders",
  "song_categories",
  "audit_log",
  "audit_revert_batches",
  "audit_revert_fields",
  "profiles",
  "bilibili_bindings",
  "user_favorites",
  "user_favorite_collections",
  "user_favorite_collection_items",
  "user_resource_preferences",
];

/**
 * 将选定来源的备份恢复到隔离验证库，并逐表比对源库与验证库的核心业务表数据
 * @param options 可选的环境变量、对象存储请求、pg_restore 执行器与数据库连接池工厂（便于测试注入）
 * @returns 恢复演练校验结果（含所用备份名、比对表数与一致标记）
 */
export async function restoreCheck({
  env = process.env,
  fetcher = fetch,
  execute = runPostgresTool,
  poolFactory = createPool,
} = {}) {
  const openRemote = configuredRemote(env, fetcher);
  // 强制要求目标库名带 atlas_restore_ 前缀且不同于源库，防止误覆盖生产库
  const target = env.RESTORE_DATABASE!;
  if (!/^atlas_restore_[a-z0-9_]+$/.test(target || ""))
    throw new Error("Restore requires an isolated database name");
  const url = new URL(env.DATABASE_URL!);
  if (decodeURIComponent(url.pathname.slice(1)) === target)
    throw new Error("Restore target must differ from the source database");
  // 读取最新备份状态与 32 字节解密密钥
  const directory = env.BACKUP_DIR || "/var/lib/nicokara-atlas/backups";
  const key = Buffer.from(
    (
      await readFile(
        env.BACKUP_KEY_FILE || "/etc/nicokara-atlas/backup.key",
        "utf8",
      )
    ).trim(),
    "hex",
  );
  let source: BackupSource;
  if (openRemote) {
    const storage = await openRemote({ createIfMissing: false });
    source = { storage, status: await remoteBackupStatus(directory, storage) };
  } else {
    const [name] = await localBackups(directory);
    if (!name) throw new Error("No local backup found in " + directory);
    source = { localFile: path.join(directory, name) };
  }
  return withBackupDump({ directory, key, ...source }, async (file) => {
    // 调用 pg_restore 将明文 dump 恢复到隔离验证库
    const dump = await open(file, "r");
    try {
      await execute(
        env.PG_RESTORE || "pg_restore",
        ["--no-owner", "--no-acl", "--exit-on-error", "--dbname", target],
        {
          env: { ...databaseEnvironment(env), PGDATABASE: target },
          timeout: 120000,
          input: dump,
        },
      );
    } finally {
      await dump.close();
    }
    // 同时连接源库与验证库，逐表按规范化顺序汇总行数据并比对是否完全一致
    const pools = [];
    try {
      const live = poolFactory(env.DATABASE_URL);
      pools.push(live);
      url.pathname = "/" + target;
      const restored = poolFactory(url.toString());
      pools.push(restored);
      for (const table of comparedTables) {
        const query = `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS data FROM ${table} t`;
        const a = (await live.query(query)).rows[0].data,
          b = (await restored.query(query)).rows[0].data;
        if (JSON.stringify(a) !== JSON.stringify(b))
          throw new Error("Restored table differs: " + table);
      }
      return {
        success: true,
        ...("storage" in source
          ? { remoteBackup: source.status.object }
          : { localBackup: source.localFile }),
        restoredTables: comparedTables.length,
        identical: true, // 源库与验证库数据完全一致
      };
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });
}

/**
 * 命令行入口：执行一次备份恢复演练校验并输出 JSON 结果
 * @param _args 命令行参数
 */
export async function main(_args: readonly string[]) {
  try {
    console.log(JSON.stringify(await restoreCheck()));
  } catch (error) {
    console.error("Restore check failed:", (error as Error).message);
    process.exitCode = 1;
  }
}

// 作为主模块运行时执行恢复演练校验
if (import.meta.main) await main(process.argv.slice(2));
