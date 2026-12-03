import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import {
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
    const status = await uploadBackupFile(file, "bucket", {
      request,
      chunkBytes: 4096,
      log: () => {},
    });
    const options = { status, key, directory, bucket: "bucket", request };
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
      BACKUP_BUCKET: "bucket",
    },
    request: options.request,
    execute: async (command, args, config) => {
      // 只允许恢复到演练库，绝不碰源库
      assert.match(command, /pg_restore$/);
      assert.equal(args[args.indexOf("--dbname") + 1], "atlas_restore_test");
      assert.equal(config.env.PGDATABASE, "atlas_restore_test");
      restored.push(await readFile(args.at(-1)));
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
  library_state: [{ id: "main", version: "v1" }],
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
    const request = async (...args) => {
      const response = await options.request(...args);
      response.arrayBuffer = () => {
        throw new Error("Full-file buffering is forbidden");
      };
      return response;
    };
    await withBackupDump({ ...options, status, request }, async (file) =>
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
          BACKUP_BUCKET: "bucket",
        },
        request: options.request,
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
