import { open, readFile } from "node:fs/promises";
import path from "node:path";
import { createPool } from "@/infra/db/database.js";
import { localBackups } from "./backup.js";
import {
  type BackupSource,
  remoteBackupStatus,
  withBackupDump,
} from "./backup-restore.js";
import { databaseEnvironment, runPostgresTool } from "./postgres-tools.js";
import { configuredRemote } from "./remote-storage.js";

/** 两个命令共用备份选择、认证解密和 pg_restore。file 指定要使用的本地归档。 */
export async function restoreArchive({
  env,
  pg,
  file,
  openRemote,
  execute,
}: {
  env: NodeJS.ProcessEnv;
  pg: ReturnType<typeof databaseEnvironment>;
  file?: string;
  openRemote: ReturnType<typeof configuredRemote>;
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
  let source: BackupSource;
  if (file !== undefined) {
    source = { localFile: path.resolve(file) };
  } else if (openRemote) {
    const storage = await openRemote({ createIfMissing: false });
    source = { storage, status: await remoteBackupStatus(directory, storage) };
  } else {
    const [name] = await localBackups(directory);
    if (!name) throw new Error("No local backup found in " + directory);
    source = { localFile: path.join(directory, name) };
  }
  await withBackupDump({ directory, key, ...source }, async (dumpFile) => {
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
  });
  return "storage" in source
    ? { remoteBackup: source.status.object }
    : { localBackup: source.localFile };
}

/** 先检查目标库的 public 模式是否有表，再读取备份并恢复。 */
export async function restore({
  env = process.env,
  file,
  fetcher = fetch,
  execute = runPostgresTool,
  poolFactory = createPool,
}: {
  env?: NodeJS.ProcessEnv;
  file?: string;
  fetcher?: typeof fetch;
  execute?: typeof runPostgresTool;
  poolFactory?: typeof createPool;
} = {}) {
  const openRemote = file === undefined ? configuredRemote(env, fetcher) : null;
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
  const source = await restoreArchive({ env, pg, file, openRemote, execute });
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
