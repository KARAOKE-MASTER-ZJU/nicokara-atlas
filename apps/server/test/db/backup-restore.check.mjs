import {
  remoteEnv,
  storageFetch,
  testBucket,
} from "../../../../tests/helpers/backup-storage.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import {
  backup,
  encryptBackup,
  uploadBackupFile,
} from "../../dist/operations/backup/backup.js";
import { withBackupDump } from "../../dist/operations/backup/backup-restore.js";
import { restoreCheck } from "../../dist/operations/backup/restore-check.js";

async function fixture(operation) {
  const root = path.resolve(tmpdir()),
    directory = await mkdtemp(path.join(root, "atlas-restore-test-"));
  assert.ok(path.resolve(directory).startsWith(root + path.sep));
  try {
    const key = randomBytes(32),
      plain = randomBytes(12013),
      encrypted = encryptBackup(plain, key),
      objects = new Map();
    const file = path.join(directory, "atlas-test.dump.enc");
    await writeFile(file, encrypted);
    const request = async (route, options = {}) => {
      if (route === "/object/list/bucket")
        return Response.json(
          [...objects.keys()].map((object) => ({
            name: object.slice("database/".length),
          })),
        );
      const object = route.replace(
        /^\/object\/(?:authenticated\/)?bucket\//,
        "",
      );
      if (options.method === "POST") {
        objects.set(object, Buffer.from(options.body));
        return new Response("{}");
      }
      return objects.has(object)
        ? new Response(objects.get(object))
        : new Response(null, { status: 404 });
    };
    const fetcher = storageFetch(request);
    const storage = await testBucket(fetcher);
    const status = await uploadBackupFile(file, storage, () => {});
    const options = { status, key, directory, storage, fetcher };
    const manifest = () => JSON.parse(objects.get(status.object));
    const update = (value) =>
      objects.set(status.object, Buffer.from(JSON.stringify(value)));
    const clean = async () =>
      assert.deepEqual(
        (await readdir(directory)).filter((name) =>
          name.startsWith("restore-"),
        ),
        [],
      );
    await operation({
      options,
      plain,
      encrypted,
      objects,
      manifest,
      update,
      clean,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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

async function runRestoreCheck(options, keyFile, poolFactory) {
  const restored = [];
  const result = await restoreCheck({
    env: {
      DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
      RESTORE_DATABASE: "atlas_restore_test",
      BACKUP_DIR: options.directory,
      BACKUP_KEY_FILE: keyFile,
      ...remoteEnv,
    },
    fetcher: options.fetcher,
    execute: async (command, args, config) => {
      // 只允许恢复到演练库，绝不碰源库
      assert.match(command, /pg_restore$/);
      assert.equal(args[args.indexOf("--dbname") + 1], "atlas_restore_test");
      assert.equal(config.env.PGDATABASE, "atlas_restore_test");
      restored.push(await config.input.readFile());
    },
    poolFactory,
  });
  return { result, restored };
}

async function prepareKey(options) {
  const keyFile = path.join(options.directory, "backup.key");
  await writeFile(keyFile, options.key.toString("hex"));
  await writeFile(
    path.join(options.directory, "status.json"),
    JSON.stringify(options.status),
  );
  return keyFile;
}

const sameRows = {
  songs: [{ id: "s_1", title: "春日影" }],
  profiles: [{ id: "p1" }],
};

test("real multipart upload feeds the restore entry, authenticates bytes and removes plaintext", () =>
  fixture(async ({ options, plain, clean }) => {
    const keyFile = await prepareKey(options);
    const db = databases({
      atlas_test: sameRows,
      atlas_restore_test: structuredClone(sameRows),
    });
    const { result, restored } = await runRestoreCheck(
      options,
      keyFile,
      db.poolFactory,
    );
    assert.equal(result.success, true);
    assert.equal(result.identical, true);
    assert.deepEqual(restored, [plain]);
    assert.deepEqual(db.closed.toSorted(), db.opened.toSorted());
    await clean();
  }));

test("restore check fails when the restored database differs from the live one", () =>
  fixture(async ({ options, clean }) => {
    const keyFile = await prepareKey(options);
    const db = databases({
      atlas_test: sameRows,
      atlas_restore_test: { ...sameRows, profiles: [] },
    });
    await assert.rejects(
      runRestoreCheck(options, keyFile, db.poolFactory),
      /Restored table differs: profiles/,
    );
    assert.deepEqual(db.closed.toSorted(), db.opened.toSorted());
    await clean();
  }));

test("legacy single-object backups still restore using a streamed download", () =>
  fixture(async ({ options, plain, encrypted, objects, clean }) => {
    const object = "database/atlas-legacy.dump.enc";
    objects.set(object, encrypted);
    const status = {
      object,
      bytes: encrypted.length,
      sha256: createHash("sha256").update(encrypted).digest("hex"),
    };
    const fetcher = async (...args) => {
      const response = await options.fetcher(...args);
      response.arrayBuffer = () => {
        throw new Error("Full-file buffering is forbidden");
      };
      return response;
    };
    const storage = await testBucket(fetcher);
    await withBackupDump({ ...options, status, storage }, async (file) =>
      assert.deepEqual(await readFile(file), plain),
    );
    await clean();
  }));

test("single-part manifests also restore", () =>
  fixture(async ({ options, encrypted, plain, objects, update, clean }) => {
    const manifest = {
      format: "NKA1-chunks-v1",
      bytes: encrypted.length,
      sha256: options.status.sha256,
      parts: [
        {
          object: "database/atlas-test.dump.enc.part-00000",
          bytes: encrypted.length,
          sha256: options.status.sha256,
        },
      ],
    };
    objects.set(manifest.parts[0].object, encrypted);
    update(manifest);
    options.status.parts = 1;
    await withBackupDump(options, async (file) =>
      assert.deepEqual(await readFile(file), plain),
    );
    await clean();
  }));

const corruptions = [
  [
    "missing part",
    (f) => f.objects.delete(f.manifest().parts[1].object),
    /HTTP 404/,
  ],
  [
    "damaged part",
    (f) => {
      const name = f.manifest().parts[0].object;
      const body = Buffer.from(f.objects.get(name));
      body[40] ^= 1;
      f.objects.set(name, body);
    },
    /checksum mismatch/,
  ],
  [
    "truncated part",
    (f) => {
      const name = f.manifest().parts[0].object;
      f.objects.set(name, f.objects.get(name).subarray(1));
    },
    /size mismatch/,
  ],
  [
    "oversized part",
    (f) => {
      const name = f.manifest().parts[0].object;
      f.objects.set(
        name,
        Buffer.concat([f.objects.get(name), Buffer.from("extra")]),
      );
    },
    /size mismatch/,
  ],
  [
    "wrong order",
    (f) => {
      const m = f.manifest();
      m.parts.reverse();
      f.update(m);
    },
    /part or order/,
  ],
  [
    "duplicate part",
    (f) => {
      const m = f.manifest();
      m.parts[1] = { ...m.parts[0] };
      f.update(m);
    },
    /part or order/,
  ],
  [
    "foreign object",
    (f) => {
      const m = f.manifest();
      m.parts[0].object = "database/atlas-other.dump.enc.part-00000";
      f.update(m);
    },
    /part or order/,
  ],
  [
    "wrong total size",
    (f) => {
      const m = f.manifest();
      m.parts[0].bytes++;
      f.update(m);
    },
    /manifest size/,
  ],
  [
    "wrong complete checksum",
    (f) => {
      const m = f.manifest();
      m.sha256 = "0".repeat(64);
      f.options.status.sha256 = m.sha256;
      f.update(m);
    },
    /Downloaded backup checksum mismatch/,
  ],
  [
    "wrong encryption key",
    (f) => {
      f.options.key = randomBytes(32);
    },
    /authenticate|authentication/i,
  ],
  [
    "invalid format",
    (f) => {
      const m = f.manifest();
      m.format = "unknown";
      f.update(m);
    },
    /Invalid backup manifest/,
  ],
];
for (const [name, corrupt, expected] of corruptions) {
  test(`restore refuses ${name} before invoking its consumer and cleans partial files`, () =>
    fixture(async (f) => {
      corrupt(f);
      let called = false;
      await assert.rejects(
        withBackupDump(f.options, () => {
          called = true;
        }),
        expected,
      );
      assert.equal(called, false);
      await f.clean();
    }));
}

test("restore removes plaintext when pg_restore fails", () =>
  fixture(async ({ options, clean }) => {
    const keyFile = path.join(options.directory, "backup.key");
    await writeFile(keyFile, options.key.toString("hex"));
    await writeFile(
      path.join(options.directory, "status.json"),
      JSON.stringify(options.status),
    );
    await assert.rejects(
      restoreCheck({
        env: {
          DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
          RESTORE_DATABASE: "atlas_restore_test",
          BACKUP_DIR: options.directory,
          BACKUP_KEY_FILE: keyFile,
          ...remoteEnv,
        },
        fetcher: options.fetcher,
        execute: async () => {
          throw new Error("synthetic pg_restore failure");
        },
        poolFactory: () => {
          assert.fail("Database comparison must not run after restore failure");
        },
      }),
      /synthetic pg_restore failure/,
    );
    await clean();
  }));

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

test("只存本地也能保留最近 30 份，解密归档后恢复到校验库并逐表比对", async (t) => {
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
  for (let i = 0; i < 30; i++)
    await writeFile(
      path.join(directory, `atlas-2000-${String(i).padStart(2, "0")}.dump.enc`),
      encryptBackup(Buffer.from("{}"), key),
    );
  await writeFile(path.join(directory, "other.dump.enc"), "keep");
  const fetcher = () =>
    assert.fail("Local backup and restore must run offline");
  const tables = { atlas_test: sameRows, atlas_restore_test: {} };
  const plain = Buffer.from(JSON.stringify(tables.atlas_test));
  const result = await backup({
    env,
    fetcher,
    execute: async (_cmd, _args, { output }) => output.writeFile(plain),
  });
  assert.equal(result.success, true);
  assert.notDeepEqual(await readFile(result.localFile), plain);
  const files = await readdir(directory);
  assert.equal(
    files.filter(
      (name) => name.startsWith("atlas-") && name.endsWith(".dump.enc"),
    ).length,
    30,
  );
  assert.ok(!files.includes("atlas-2000-00.dump.enc"));
  assert.ok(files.includes("other.dump.enc"));
  const check = await restoreCheck({
    env,
    fetcher,
    poolFactory: databases(tables).poolFactory,
    execute: async (_cmd, _args, { env: pg, input }) => {
      assert.equal(pg.PGDATABASE, "atlas_restore_test");
      tables.atlas_restore_test = JSON.parse(await input.readFile("utf8"));
    },
  });
  assert.equal(check.localBackup, result.localFile);
  assert.equal(check.identical, true);
  assert.deepEqual(tables.atlas_restore_test, sameRows);
});

test("指定未知远端时，备份和恢复都在读库或凭据之前报出可选值", async () => {
  const env = { BACKUP_REMOTE: "unknown" };
  for (const run of [backup, restoreCheck])
    await assert.rejects(run({ env }), /BACKUP_REMOTE.*local.*supabase/);
});

test("远端桶拒绝写入时保留本地归档，恢复按选择的来源读取", async (t) => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "atlas-backup-remote-failure-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = {
    ...remoteEnv,
    BACKUP_DIR: directory,
    BACKUP_KEY_FILE: path.join(directory, "key"),
    DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
    RESTORE_DATABASE: "atlas_restore_test",
  };
  await writeFile(env.BACKUP_KEY_FILE, randomBytes(32).toString("hex"));
  const plain = Buffer.from("archive");
  const fetcher = async () => Response.json({ public: true });
  await assert.rejects(
    backup({
      env,
      fetcher,
      execute: async (_cmd, _args, { output }) => output.writeFile(plain),
    }),
    /bucket must be private/,
  );
  const execute = async (_cmd, _args, { input }) =>
    assert.deepEqual(await input.readFile(), plain);
  const poolFactory = databases({
    atlas_test: sameRows,
    atlas_restore_test: sameRows,
  }).poolFactory;
  await assert.rejects(
    restoreCheck({ env, fetcher, execute, poolFactory }),
    /bucket must be private/,
  );
  delete env.BACKUP_REMOTE;
  assert.equal(
    (await restoreCheck({ env, fetcher, execute, poolFactory })).identical,
    true,
  );
});

test("本机没有归档和状态文件时，从私有桶的分片清单恢复", () =>
  fixture(async ({ options, plain, clean }) => {
    const keyFile = await prepareKey(options);
    await rm(path.join(options.directory, "status.json"));
    await rm(path.join(options.directory, "atlas-test.dump.enc"));
    const db = databases({
      atlas_test: sameRows,
      atlas_restore_test: sameRows,
    });
    const { result, restored } = await runRestoreCheck(
      options,
      keyFile,
      db.poolFactory,
    );
    assert.equal(result.remoteBackup, options.status.object);
    assert.deepEqual(restored, [plain]);
    await clean();
  }));
