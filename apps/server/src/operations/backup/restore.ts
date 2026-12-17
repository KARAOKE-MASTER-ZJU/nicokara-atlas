import { createDecipheriv } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { createPool } from "@/infra/db/database.js";
import { localBackups } from "./backup.js";
import { databaseEnvironment, runPostgresTool } from "./postgres-tools.js";

/**
 * 流式解密 NKA1 格式的 AES-256-GCM 密文文件并校验认证标签
 * @param source 密文文件路径
 * @param target 明文 dump 输出路径（独占创建，权限 0600）
 * @param key 32 字节解密密钥
 */
async function decryptFile(source: string, target: string, key: Buffer) {
  // 读取前 32 字节文件头：魔数(4B) + Nonce(12B) + AuthTag(16B)
  const handle = await open(source, "r"),
    header = Buffer.alloc(32);
  try {
    const { bytesRead } = await handle.read(header, 0, 32, 0);
    if (bytesRead !== 32 || header.subarray(0, 4).toString() !== "NKA1")
      throw new Error("Invalid encrypted backup");
  } finally {
    await handle.close();
  }
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(4, 16));
  decipher.setAuthTag(header.subarray(16, 32));
  await pipeline(
    createReadStream(source, { start: 32 }),
    decipher,
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
  );
}

/** 两个命令共用备份选择、认证解密和 pg_restore。file 指定要使用的本地归档。 */
export async function restoreArchive({
  env,
  pg,
  file,
  execute,
}: {
  env: NodeJS.ProcessEnv;
  pg: ReturnType<typeof databaseEnvironment>;
  file?: string;
  execute: typeof runPostgresTool;
}) {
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
  let localFile: string;
  if (file !== undefined) {
    localFile = path.resolve(file);
  } else {
    const [name] = await localBackups(directory);
    if (!name) throw new Error("No local backup found in " + directory);
    localFile = path.join(directory, name);
  }
  if (key.length !== 32) throw new Error("Invalid backup key");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(path.join(directory, "restore-"));
  try {
    const dumpFile = path.join(temporary, "backup.dump");
    await decryptFile(localFile, dumpFile, key);
    const input = await open(dumpFile, "r");
    try {
      await execute(
        env.PG_RESTORE || "pg_restore",
        [
          "--no-owner",
          "--no-acl",
          "--exit-on-error",
          "--single-transaction",
          "--dbname",
          pg.PGDATABASE,
        ],
        { env: pg, timeout: 120000, input },
      );
    } finally {
      await input.close();
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { localBackup: localFile };
}

/** 先检查目标库的 public 模式是否有表，再读取备份并恢复。 */
export async function restore({
  env = process.env,
  file,
  execute = runPostgresTool,
  poolFactory = createPool,
}: {
  env?: NodeJS.ProcessEnv;
  file?: string;
  execute?: typeof runPostgresTool;
  poolFactory?: typeof createPool;
} = {}) {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const pg = databaseEnvironment(env);
  const pool = poolFactory(env.DATABASE_URL);
  try {
    const {
      rows: [target],
    } = await pool.query<{ name: string; occupied: boolean }>(`
      SELECT current_database() AS name, EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f')
      ) AS occupied`);
    if (target.occupied)
      throw new Error(
        "Restore target is not empty: public already contains tables",
      );
    pg.PGDATABASE = target.name;
  } finally {
    await pool.end();
  }
  const source = await restoreArchive({ env, pg, file, execute });
  // 恢复后操作日志编号可能再次出现，强制旧浏览器重新读取曲库。旧备份在升级时初始化。
  const restored = poolFactory(env.DATABASE_URL);
  try {
    const meta = await restored.query(
      "SELECT to_regclass('public.catalog_meta') AS name",
    );
    if (meta.rows[0].name)
      await restored.query(
        "UPDATE catalog_meta SET epoch=gen_random_uuid()::text",
      );
  } finally {
    await restored.end();
  }
  return { success: true, database: pg.PGDATABASE, ...source };
}

export async function main(args: readonly string[]) {
  try {
    if (args.length > 1 || args[0] === "")
      throw new Error("Usage: restore.js [local-backup-file]");
    console.log(JSON.stringify(await restore({ file: args[0] })));
  } catch (error) {
    console.error("Restore failed:", (error as Error).message);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main(process.argv.slice(2));
