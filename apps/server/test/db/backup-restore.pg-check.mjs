import "../../../../tests/helpers/test-database-env.mjs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPool } from "../../dist/infra/db/database.js";
import {
  databaseEnvironment,
  encryptBackupFile,
  uploadBackupFile,
} from "../../dist/operations/backup/backup.js";
import { restoreCheck } from "../../dist/operations/backup/restore-check.js";

// Supply two precreated, empty disposable databases owned by the test role.
// The shared guard refuses production DATABASE_URL and non-loopback sources.
const sourceUrl = process.env.ATLAS_TEST_DATABASE_URL,
  target = process.env.RESTORE_DATABASE;
if (!/^atlas_restore_test_[a-z0-9_]+$/.test(target || ""))
  throw new Error("Use an empty atlas_restore_test_ database");
const targetUrl = new URL(sourceUrl);
targetUrl.pathname = "/" + target;
const source = createPool(sourceUrl),
  restored = createPool(targetUrl.toString());
const execute = promisify(execFile);
// 表结构只取自 schema.sql；恢复检查逐表比较的那几张表各放一行合成数据
const schema = await readFile(
  new URL("../../resources/schema.sql", import.meta.url),
  "utf8",
);
const synthetic = [
  "INSERT INTO songs(id,title,artist) VALUES('s_restore','恢复演练','合成')",
  "INSERT INTO videos(id,bvid,page,cid,song_id,title,source,vocal) VALUES('v_restore','BV1aa411c7mA',1,6300000001,'s_restore','恢复演练 卡拉OK','manual','off')",
  "INSERT INTO categories(id,name) VALUES('c_restore','恢复演练')",
  "INSERT INTO song_categories VALUES('s_restore','c_restore')",
  "INSERT INTO audit_log(actor,action,entity,entity_id,after) VALUES('system:test','create','song','s_restore','{}')",
  "INSERT INTO profiles(id,username) VALUES('00000000-0000-4000-8000-000000000001','restore')",
  "INSERT INTO user_favorites VALUES('00000000-0000-4000-8000-000000000001','s_restore')",
  "INSERT INTO admins(id,email,password_hash) VALUES('00000000-0000-4000-8000-000000000002','restore@test.local','x')",
];
const root = path.resolve(tmpdir()),
  directory = await mkdtemp(path.join(root, "atlas-pg-restore-"));
if (!path.resolve(directory).startsWith(root + path.sep))
  throw new Error("Invalid test temporary directory");
let prepared = false;
try {
  for (const pool of [source, restored]) {
    const result = await pool.query(
      "SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema='public'",
    );
    if (result.rows[0].count !== 0)
      throw new Error(
        "Restore regression requires two empty disposable databases",
      );
  }
  prepared = true;
  await source.query(schema);
  for (const sql of synthetic) await source.query(sql);
  const dump = path.join(directory, "source.dump"),
    encrypted = path.join(directory, "atlas-pg-test.dump.enc"),
    key = randomBytes(32),
    objects = new Map();
  await execute(
    process.env.PG_DUMP || "pg_dump",
    ["--format=custom", "--no-owner", "--no-acl", "--file", dump],
    { env: databaseEnvironment(sourceUrl), timeout: 30000 },
  );
  await encryptBackupFile(dump, encrypted, key);
  const request = async (route, options = {}) => {
    const object = route.replace(/^\/object\/(?:authenticated\/)?test\//, "");
    if (options.method === "POST") {
      objects.set(object, Buffer.from(options.body));
      return new Response("{}");
    }
    return objects.has(object)
      ? new Response(objects.get(object))
      : new Response(null, { status: 404 });
  };
  const status = await uploadBackupFile(encrypted, "test", {
    request,
    chunkBytes: 1024,
    log: () => {},
  });
  const keyFile = path.join(directory, "backup.key");
  await writeFile(keyFile, key.toString("hex"), { mode: 0o600 });
  await writeFile(path.join(directory, "status.json"), JSON.stringify(status), {
    mode: 0o600,
  });
  const result = await restoreCheck({
    env: {
      ...process.env,
      DATABASE_URL: sourceUrl,
      BACKUP_DIR: directory,
      BACKUP_KEY_FILE: keyFile,
      BACKUP_BUCKET: "test",
      PG_RESTORE: process.env.PG_RESTORE || "pg_restore",
    },
    request,
  });
  console.log(
    JSON.stringify({ ...result, synthetic: true, parts: status.parts }),
  );
} finally {
  try {
    if (prepared)
      for (const pool of [source, restored])
        for (const { tablename } of (
          await pool.query(
            "SELECT tablename FROM pg_tables WHERE schemaname='public'",
          )
        ).rows)
          await pool.query(`DROP TABLE IF EXISTS "${tablename}" CASCADE`);
  } finally {
    await Promise.all([source.end(), restored.end()]);
    await rm(directory, { recursive: true, force: true });
  }
}
