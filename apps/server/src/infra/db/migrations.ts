import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool, PoolClient } from "pg";
import { resolveRuntimePaths } from "@/runtime-paths.js";
import { transactionOnClient } from "./database.js";

interface MigrationRecord {
  version: number;
  name: string;
  checksum: string;
}

interface Migration extends MigrationRecord {
  sql: string;
}

const lockName = "nicokara-atlas/schema-migrations";

/** 文件名按四位编号排序。先读完整目录，缺号或重号时整批停止。 */
async function readMigrations(directory: string): Promise<Migration[]> {
  const names = (await readdir(directory))
    .filter((name) => !name.startsWith("."))
    .sort();
  if (!names.length) throw new Error(`迁移目录为空：${directory}`);
  return Promise.all(
    names.map(async (name, index) => {
      const version = index + 1;
      const expected = String(version).padStart(4, "0");
      const match = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/.exec(name);
      if (match?.[1] !== expected)
        throw new Error(
          `迁移文件 ${name} 的编号或名称无效，此处应使用编号 ${expected}，例如 ${expected}_update_songs.sql`,
        );
      const bytes = await readFile(join(directory, name));
      return {
        version,
        name,
        checksum: createHash("sha256").update(bytes).digest("hex"),
        sql: bytes.toString("utf8"),
      };
    }),
  );
}

/** 已执行记录必须与发布包开头逐份相符。无记录的开发旧库不能当作空库接管。 */
async function appliedCount(client: PoolClient, files: Migration[]) {
  const tables = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = current_schema() ORDER BY tablename",
  );
  if (!tables.rows.some(({ tablename }) => tablename === "schema_migrations")) {
    if (tables.rows.length)
      throw new Error(
        `数据库已有表 ${tables.rows[0].tablename}，但缺少 schema_migrations。请核对连接，旧开发库需重建。`,
      );
    return 0;
  }
  const { rows } = await client.query<MigrationRecord>(
    "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
  );
  if (!rows.length)
    throw new Error(
      "schema_migrations 已存在，但缺少基线记录。请核对数据库或备份。",
    );
  const extra = rows.filter((row) => row.version > files.length);
  if (extra.length)
    throw new Error(
      `数据库比发布包更新，多出的迁移：${extra.map((row) => row.name).join("、")}。请使用包含这些迁移的版本。`,
    );
  for (const [index, row] of rows.entries()) {
    const file = files[index];
    if (row.version !== file.version || row.name !== file.name)
      throw new Error(
        `迁移历史不一致：数据库记录为 ${row.name}（编号 ${row.version}），发布包此处为 ${file.name}。`,
      );
    if (row.checksum !== file.checksum)
      throw new Error(
        `已执行的迁移 ${file.name} 校验值不一致：数据库 SHA-256 为 ${row.checksum}，文件为 ${file.checksum}。`,
      );
  }
  return rows.length;
}

/** 启动前在同一会话持锁，逐份迁移并登记。只读实例只核对发布包与数据库。 */
export async function migrateDatabase(
  pool: Pick<Pool, "connect">,
  { directory = resolveRuntimePaths().migrations, readOnly = false } = {},
) {
  const files = await readMigrations(directory);
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      lockName,
    ]);
    const pending = files.slice(await appliedCount(client, files));
    if (readOnly && pending.length)
      throw new Error(
        `READ_ONLY=true，待执行迁移：${pending.map((file) => file.name).join("、")}。请先启动可写实例。`,
      );
    for (const file of pending) {
      try {
        await transactionOnClient(client, async (tx) => {
          await tx.query(file.sql);
          await tx.query(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
            [file.version, file.name, file.checksum],
          );
        });
      } catch (error) {
        throw new Error(
          `迁移 ${file.name} 失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }
  } finally {
    // 连接中断时让池销毁会话，既能释放咨询锁，也能保留原来的迁移错误。
    const released = await client
      .query<{ unlocked: boolean }>(
        "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
        [lockName],
      )
      .then(
        ({ rows }) => rows[0]?.unlocked === true,
        () => false,
      );
    client.release(!released);
  }
}
