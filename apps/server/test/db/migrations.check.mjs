import assert from "node:assert/strict";
import {
  appendFile,
  cp,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateDatabase } from "../../dist/infra/db/migrations.js";
import { resolveRuntimePaths } from "../../dist/runtime-paths.js";
import { initializeRuntime } from "../../dist/runtime.js";
import { createTestPool } from "../../../../tests/helpers/database.mjs";

/** 在实际发布链后追加测试用 SQL，模拟一次升级和回退到旧包。 */
async function release(t) {
  const directory = await mkdtemp(join(tmpdir(), "atlas-migrations-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(resolveRuntimePaths().migrations, directory, { recursive: true });
  let version = (await readdir(directory)).filter((name) =>
    name.endsWith(".sql"),
  ).length;
  const db = createTestPool();
  t.after(() => db.end());
  return {
    db,
    directory,
    run: (readOnly = false) => migrateDatabase(db, { directory, readOnly }),
    async add(label, sql) {
      const name = String(++version).padStart(4, "0") + "_" + label + ".sql";
      await writeFile(join(directory, name), sql);
      return name;
    },
  };
}

test("升级按编号建表和搬数据，重启沿用原数据及迁移记录", async (t) => {
  const { db, run, add } = await release(t);
  await run();
  await add(
    "create_tracks",
    "CREATE TABLE tracks (title text); INSERT INTO tracks VALUES ('旧曲');",
  );
  await add("rename_tracks", "UPDATE tracks SET title = title || '（校订）';");
  await assert.rejects(
    run(true),
    /READ_ONLY=true.*create_tracks.*rename_tracks/u,
  );
  assert.equal(
    (await db.query("SELECT to_regclass('tracks') AS tracks")).rows[0].tracks,
    null,
  );

  await run();
  const history = () =>
    db.query("SELECT * FROM schema_migrations ORDER BY version");
  const before = (await history()).rows;
  await run();
  assert.deepEqual((await history()).rows, before);
  assert.deepEqual((await db.query("SELECT title FROM tracks")).rows, [
    { title: "旧曲（校订）" },
  ]);
});

test("一份迁移失败时回滚其数据和登记，修好后从失败处继续", async (t) => {
  const { db, directory, run, add } = await release(t);
  const ready = await add(
    "create_notes",
    "CREATE TABLE notes (message text); INSERT INTO notes VALUES ('原值');",
  );
  const failed = await add(
    "update_notes",
    "UPDATE notes SET message = '半成品'; SELECT 1/0;",
  );
  await assert.rejects(
    run(),
    (error) =>
      error.message.includes(failed) &&
      error.message.includes("division by zero"),
  );
  const notes = async () => (await db.query("SELECT message FROM notes")).rows;
  assert.deepEqual(await notes(), [{ message: "原值" }]);
  const last = async () =>
    (
      await db.query(
        "SELECT name FROM schema_migrations ORDER BY version DESC LIMIT 1",
      )
    ).rows[0].name;
  assert.equal(await last(), ready);
  await writeFile(
    join(directory, failed),
    "UPDATE notes SET message = '完成';",
  );
  await run();
  assert.deepEqual(await notes(), [{ message: "完成" }]);
  assert.equal(await last(), failed);
});

test("拒绝被修改的历史文件，回退旧发布包时列出所有多出的迁移", async (t) => {
  const { directory, run, add } = await release(t);
  const first = await add(
    "create_versions",
    "CREATE TABLE versions (id integer);",
  );
  const second = await add("fill_versions", "INSERT INTO versions VALUES (1);");
  await run();
  await appendFile(join(directory, first), "\n-- 已执行的文件被改过\n");
  await assert.rejects(
    run(),
    (error) =>
      error.message.includes(first) && error.message.includes("SHA-256"),
  );
  await rm(join(directory, first));
  await rm(join(directory, second));
  await assert.rejects(
    run(),
    (error) =>
      error.message.includes("数据库比发布包更新") &&
      [first, second].every((name) => error.message.includes(name)),
  );
});

test("只读启动要求库已升级，保留原有任务状态和账号", async (t) => {
  const db = createTestPool();
  t.after(() => db.end());
  const log = { info: t.mock.fn() };
  await assert.rejects(initializeRuntime(db, true, log), /READ_ONLY=true/);
  assert.equal(
    (await db.query("SELECT to_regclass('schema_migrations') AS history"))
      .rows[0].history,
    null,
  );
  await migrateDatabase(db);
  await db.query(
    "INSERT INTO task_runs(kind, label) VALUES ('subscription', '合集扫描')",
  );
  await db.query("SET default_transaction_read_only = on");
  await initializeRuntime(db, true, log);
  assert.deepEqual((await db.query("SELECT username FROM profiles")).rows, []);
  assert.ok(
    !log.info.mock.calls.some(
      (call) => call.arguments[1] === "初始管理员已创建",
    ),
  );
  assert.deepEqual((await db.query("SELECT status FROM task_runs")).rows, [
    { status: "running" },
  ]);
});

test("已有业务表但没有迁移记录的开发库需要重建，原数据保留", async (t) => {
  const db = createTestPool();
  t.after(() => db.end());
  await db.query(
    "CREATE TABLE songs(id text); INSERT INTO songs VALUES ('旧歌');",
  );
  await assert.rejects(
    migrateDatabase(db),
    /已有表 songs.*缺少 schema_migrations/u,
  );
  assert.deepEqual((await db.query("SELECT id FROM songs")).rows, [
    { id: "旧歌" },
  ]);
  assert.equal(
    (await db.query("SELECT to_regclass('schema_migrations') AS history"))
      .rows[0].history,
    null,
  );
});
