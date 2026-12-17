import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { encryptBackup } from "../../dist/operations/backup/backup.js";
import { restore } from "../../dist/operations/backup/restore.js";

async function fixture(t) {
  const directory = await mkdtemp(
    path.join(tmpdir(), "atlas-restore-command-"),
  );
  const db = new PGlite();
  t.after(async () => {
    try {
      await db.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const key = randomBytes(32),
    keyFile = path.join(directory, "key");
  await writeFile(keyFile, key.toString("hex"));
  const {
    rows: [{ name }],
  } = await db.query("SELECT current_database() AS name");
  const options = {
    env: {
      DATABASE_URL: "postgresql://127.0.0.1/" + name,
      BACKUP_DIR: directory,
      BACKUP_KEY_FILE: keyFile,
    },
    poolFactory: () => ({
      query: db.query.bind(db),
      end: async () => {},
    }),
    execute: async (_cmd, _args, { input, env }) => {
      assert.equal(env.PGDATABASE, name);
      const rows = JSON.parse(await input.readFile("utf8"));
      await db.exec("CREATE TABLE songs(id integer PRIMARY KEY, title text)");
      for (const row of rows)
        await db.query("INSERT INTO songs VALUES($1,$2)", [row.id, row.title]);
    },
  };
  const archive = async (stamp, rows) => {
    const file = path.join(directory, `atlas-${stamp}.dump.enc`);
    await writeFile(
      file,
      encryptBackup(Buffer.from(JSON.stringify(rows)), key),
    );
    return file;
  };
  return { db, name, options, archive };
}

test("正式恢复把最新备份写进空库，返回备份文件和实际库名", async (t) => {
  const { db, name, options, archive } = await fixture(t);
  await archive("2026-01-01", [{ id: 1, title: "旧标题" }]);
  const rows = [
    { id: 1, title: "第一首" },
    { id: 2, title: "第二首" },
  ];
  const latest = await archive("2026-01-02", rows);
  const result = await restore({
    ...options,
    execute: async (...args) => {
      await options.execute(...args);
      await db.exec(
        "CREATE TABLE catalog_meta(epoch text); INSERT INTO catalog_meta VALUES('old')",
      );
    },
  });
  const meta = await db.query("SELECT epoch FROM catalog_meta");
  assert.notEqual(meta.rows[0].epoch, "old", "恢复后不再沿用备份的增量游标");
  assert.equal(result.success, true);
  assert.equal(result.database, name);
  assert.equal(result.localBackup, latest);
  assert.deepEqual(
    (await db.query("SELECT * FROM songs ORDER BY id")).rows,
    rows,
  );
});

test("目标 public 已有任何表就拒绝恢复，保留原表和数据", async (t) => {
  const { db, options, archive } = await fixture(t);
  await archive("2026-01-02", [{ id: 1, title: "备份中的歌" }]);
  await db.exec(
    "CREATE TABLE existing (value int); INSERT INTO existing VALUES(42)",
  );
  await assert.rejects(
    restore({
      ...options,
      execute: () => assert.fail("非空库不能调用恢复工具"),
    }),
    /not empty/,
  );
  assert.deepEqual((await db.query("TABLE existing")).rows, [{ value: 42 }]);
  assert.deepEqual(
    (
      await db.query(
        "SELECT tablename FROM pg_tables WHERE schemaname='public'",
      )
    ).rows,
    [{ tablename: "existing" }],
  );
});

test("指定本地旧备份时使用该文件", async (t) => {
  const { db, options, archive } = await fixture(t);
  const oldRows = [{ id: 1, title: "旧标题" }];
  const file = await archive("2026-01-01", oldRows);
  await archive("2026-01-02", [{ id: 1, title: "新标题" }]);
  const result = await restore({
    ...options,
    file,
  });
  assert.equal(result.localBackup, file);
  assert.deepEqual((await db.query("TABLE songs")).rows, oldRows);
});
