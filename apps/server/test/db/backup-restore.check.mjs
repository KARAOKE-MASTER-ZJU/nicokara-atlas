import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  backup,
  encryptBackup,
  decryptBackup,
  encryptBackupFile,
} from "../../dist/operations/backup/backup.js";
import { restoreCheck } from "../../dist/operations/backup/restore-check.js";

async function localFixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "atlas-restore-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = randomBytes(32);
  const keyFile = path.join(directory, "backup.key");
  await writeFile(keyFile, key.toString("hex"));
  await writeFile(
    path.join(directory, "atlas-test.dump.enc"),
    encryptBackup(randomBytes(12013), key),
  );
  return {
    DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
    RESTORE_DATABASE: "atlas_restore_test",
    BACKUP_DIR: directory,
    BACKUP_KEY_FILE: keyFile,
  };
}

async function assertPlaintextRemoved(directory) {
  assert.deepEqual(
    (await readdir(directory)).filter((name) => name.startsWith("restore-")),
    [],
  );
}

/**
 * 用内存表模拟源库与恢复库，按库名返回各自的数据
 * @param tables 库名 -> 表数据；未列出的表按空表处理
 */
function databases(tables) {
  const opened = [],
    closed = [];
  return {
    opened,
    closed,
    poolFactory: (url) => {
      const name = new URL(url).pathname.slice(1);
      assert.ok(name in tables, name);
      opened.push(name);
      return {
        query: async (sql) => ({
          rows: [{ data: tables[name][sql.match(/FROM (\w+)/)[1]] ?? [] }],
        }),
        end: async () => void closed.push(name),
      };
    },
  };
}

const sameRows = {
  songs: [{ id: "s_1", title: "春日影" }],
  profiles: [{ id: "p1" }],
};

test("streamed encryption preserves NKA1 format and authenticates plaintext", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "atlas-backup-"));
  try {
    const plain = randomBytes(1024 * 1024 + 77),
      key = randomBytes(32),
      source = path.join(dir, "dump"),
      target = path.join(dir, "backup");
    await writeFile(source, plain);
    await encryptBackupFile(source, target, key);
    const encrypted = await readFile(target);
    assert.deepEqual(decryptBackup(encrypted, key), plain);
    encrypted[40] ^= 1;
    assert.throws(() => decryptBackup(encrypted, key));
    await assert.rejects(
      encryptBackupFile(source, target, Buffer.alloc(3)),
      /32 bytes/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("restore check fails when the restored database differs from the live one", async (t) => {
  const env = await localFixture(t);
  const db = databases({
    atlas_test: sameRows,
    atlas_restore_test: { ...sameRows, profiles: [] },
  });
  await assert.rejects(
    restoreCheck({ env, execute: async () => {}, poolFactory: db.poolFactory }),
    /Restored table differs: profiles/,
  );
  assert.deepEqual(db.closed.toSorted(), db.opened.toSorted());
  await assertPlaintextRemoved(env.BACKUP_DIR);
});

test("restore refuses a wrong encryption key before applying data and removes partial plaintext", async (t) => {
  const env = await localFixture(t);
  await writeFile(env.BACKUP_KEY_FILE, randomBytes(32).toString("hex"));
  await assert.rejects(
    restoreCheck({
      env,
      execute: () =>
        assert.fail("Unauthenticated data must not reach pg_restore"),
    }),
    /authenticate|authentication/i,
  );
  await assertPlaintextRemoved(env.BACKUP_DIR);
});

test("restore removes plaintext when pg_restore fails", async (t) => {
  const env = await localFixture(t);
  await assert.rejects(
    restoreCheck({
      env,
      execute: async () => {
        throw new Error("synthetic pg_restore failure");
      },
      poolFactory: () =>
        assert.fail("Database comparison must not run after restore failure"),
    }),
    /synthetic pg_restore failure/,
  );
  await assertPlaintextRemoved(env.BACKUP_DIR);
});

test("restore rejects the source database as its target before reading files", async () => {
  await assert.rejects(
    restoreCheck({
      env: {
        DATABASE_URL: "postgresql://127.0.0.1/atlas_restore_test",
        RESTORE_DATABASE: "atlas_restore_test",
      },
    }),
    /differ from the source/,
  );
  await assert.rejects(
    restoreCheck({ env: { RESTORE_DATABASE: "production" } }),
    /isolated database/,
  );
});

test("本地只保留最近几份，解密归档后恢复到校验库并逐表比对", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "atlas-local-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = {
    BACKUP_DIR: directory,
    BACKUP_KEY_FILE: path.join(directory, "key"),
    DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
    RESTORE_DATABASE: "atlas_restore_test",
  };
  const key = randomBytes(32);
  await writeFile(env.BACKUP_KEY_FILE, key.toString("hex"));
  // 已有 3 份，只保留 3 份：最旧的一份被删掉
  for (let i = 0; i < 3; i++)
    await writeFile(
      path.join(directory, `atlas-2000-${String(i).padStart(2, "0")}.dump.enc`),
      encryptBackup(Buffer.from("{}"), key),
    );
  await writeFile(path.join(directory, "other.dump.enc"), "keep");
  const tables = { atlas_test: sameRows, atlas_restore_test: {} };
  const plain = Buffer.from(JSON.stringify(tables.atlas_test));
  const result = await backup({
    env,
    execute: async (_cmd, _args, { output }) => output.writeFile(plain),
    keep: 3,
  });
  assert.equal(result.success, true);
  assert.notDeepEqual(await readFile(result.localFile), plain);
  const files = await readdir(directory);
  assert.equal(
    files.filter(
      (name) => name.startsWith("atlas-") && name.endsWith(".dump.enc"),
    ).length,
    3,
  );
  assert.ok(!files.includes("atlas-2000-00.dump.enc"));
  assert.ok(files.includes("other.dump.enc"));
  const db = databases(tables);
  const check = await restoreCheck({
    env,
    poolFactory: db.poolFactory,
    execute: async (command, args, { env: pg, input }) => {
      assert.match(command, /pg_restore$/);
      assert.equal(args[args.indexOf("--dbname") + 1], "atlas_restore_test");
      assert.equal(pg.PGDATABASE, "atlas_restore_test");
      const restored = await input.readFile();
      assert.deepEqual(restored, plain);
      tables.atlas_restore_test = JSON.parse(restored.toString("utf8"));
    },
  });
  assert.equal(check.success, true);
  assert.equal(check.localBackup, result.localFile);
  assert.equal(check.identical, true);
  assert.deepEqual(tables.atlas_restore_test, sameRows);
  assert.deepEqual(db.closed.toSorted(), db.opened.toSorted());
  await assertPlaintextRemoved(directory);
});
