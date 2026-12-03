import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPool } from "@/infra/db/database.js";
import { databaseEnvironment, storageRequest } from "./backup.js";
import { withBackupDump } from "./backup-restore.js";

/** 把已校验的备份恢复到单独的验证库，逐表对照源库和验证库中六张业务表的行数据。 */
export async function restoreCheck({
  env = process.env,
  request = storageRequest,
  execute = promisify(execFile),
  poolFactory = createPool,
} = {}) {
  const target = env.RESTORE_DATABASE!;
  if (!/^atlas_restore_[a-z0-9_]+$/.test(target || ""))
    throw new Error("Restore requires an isolated database name");
  const url = new URL(env.DATABASE_URL!);
  if (decodeURIComponent(url.pathname.slice(1)) === target)
    throw new Error("Restore target must differ from the source database");
  const directory = env.BACKUP_DIR || "/var/lib/nicokara-atlas/backups";
  const status = JSON.parse(await readFile(directory + "/status.json", "utf8"));
  const key = Buffer.from(
    (
      await readFile(
        env.BACKUP_KEY_FILE || "/etc/nicokara-atlas/backup.key",
        "utf8",
      )
    ).trim(),
    "hex",
  );
  return withBackupDump(
    {
      status,
      key,
      directory,
      bucket: env.BACKUP_BUCKET || "nicokara-ecs-backups",
      request,
    },
    async (file) => {
      const environment = {
        ...databaseEnvironment(env.DATABASE_URL!),
        PGDATABASE: target,
      };
      await execute(
        env.PG_RESTORE || "/usr/pgsql-17/bin/pg_restore",
        ["--no-owner", "--no-acl", "--exit-on-error", "--dbname", target, file],
        { env: environment, timeout: 120000 },
      );
      const pools = [];
      try {
        const live = poolFactory(env.DATABASE_URL);
        pools.push(live);
        url.pathname = "/" + target;
        const restored = poolFactory(url.toString());
        pools.push(restored);
        for (const table of [
          "library_state",
          "profiles",
          "user_favorites",
          "admins",
          "library_history",
          "migration_runs",
        ]) {
          const query = `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS data FROM ${table} t`;
          const a = (await live.query(query)).rows[0].data,
            b = (await restored.query(query)).rows[0].data;
          if (JSON.stringify(a) !== JSON.stringify(b))
            throw new Error("Restored table differs: " + table);
        }
        return {
          success: true,
          remoteBackup: status.object,
          restoredTables: 6,
          identical: true,
        };
      } finally {
        await Promise.all(pools.map((pool) => pool.end()));
      }
    },
  );
}

export async function main(_args: readonly string[]) {
  try {
    console.log(JSON.stringify(await restoreCheck()));
  } catch (error) {
    console.error("Restore check failed:", (error as Error).message);
    process.exitCode = 1;
  }
}
if (import.meta.main) await main(process.argv.slice(2));
