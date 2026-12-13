import {
  storageFetch,
  testBucket,
} from "../../../tests/helpers/backup-storage.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  encryptBackupFile,
  decryptBackup,
  uploadBackupFile,
  pruneRemoteBackups,
} from "../dist/operations/backup/backup.js";

test("streamed encryption preserves NKA1 format and authenticates plaintext", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "atlas-backup-"));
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

test("multipart backup obeys size limit, retries, and publishes a verified restore manifest", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "atlas-backup-"));
  try {
    const plain = randomBytes(10003),
      file = path.join(dir, "atlas-test.dump.enc"),
      objects = new Map();
    let failed = false;
    await writeFile(file, plain);
    const request = async (route, options = {}) => {
      const object = route.replace(
        /^\/object\/(?:authenticated\/)?bucket\//,
        "",
      );
      if (options.method === "POST") {
        if (!failed) {
          failed = true;
          throw new Error("transient timeout");
        }
        const body = Buffer.from(options.body);
        if (!object.endsWith(".json")) assert.ok(body.length <= 4096);
        objects.set(object, body);
        return new Response("{}");
      }
      return new Response(objects.get(object));
    };
    const status = await uploadBackupFile(
      file,
      await testBucket(storageFetch(request)),
      () => {},
    );
    assert.equal(status.parts, 3);
    const manifest = JSON.parse(objects.get(status.object));
    assert.equal(manifest.format, "NKA1-chunks-v1");
    assert.equal(manifest.sha256, status.sha256);
    assert.deepEqual(
      Buffer.concat(manifest.parts.map((part) => objects.get(part.object))),
      plain,
    );
    const corrupted = async (route, options) =>
      options?.method === "POST"
        ? request(route, options)
        : new Response("corrupt");
    await assert.rejects(
      uploadBackupFile(
        file,
        await testBucket(storageFetch(corrupted)),
        () => {},
      ),
      /checksum mismatch/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("retention paginates and removes only obsolete complete backups and their parts", async () => {
  const backups = Array.from({ length: 35 }, (_, i) => {
    const base = `atlas-${String(99 - i).padStart(3, "0")}.dump.enc`;
    return [
      base + ".manifest.json",
      base + ".part-00000",
      base + ".part-00001",
    ];
  });
  const rows = [...backups.flat(), "unrelated.txt"]
    .map((name) => ({ name }))
    .sort((a, b) => b.name.localeCompare(a.name));
  const deleted = [];
  const request = async (route, options) => {
    const body = JSON.parse(options.body);
    if (options.method === "DELETE") {
      deleted.push(...body.prefixes);
      return new Response("{}");
    }
    return Response.json(rows.slice(body.offset, body.offset + body.limit));
  };
  await pruneRemoteBackups(await testBucket(storageFetch(request)));
  const expected = backups
    .slice(30)
    .flat()
    .map((name) => "database/" + name);
  assert.deepEqual(deleted.toSorted(), expected.toSorted());
});
