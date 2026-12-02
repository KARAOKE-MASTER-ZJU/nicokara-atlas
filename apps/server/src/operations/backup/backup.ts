import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  unlink,
  open,
  stat,
} from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
} from "node:crypto";
import path from "node:path";
const execute = promisify(execFile);
export function databaseEnvironment(connectionString: string) {
  const url = new URL(connectionString);
  return {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
  };
}
export function encryptBackup(data: Buffer, key: Buffer) {
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([
    Buffer.from("NKA1"),
    nonce,
    cipher.getAuthTag(),
    encrypted,
  ]);
}
export function decryptBackup(data: Buffer, key: Buffer) {
  if (data.subarray(0, 4).toString() !== "NKA1")
    throw new Error("Invalid encrypted backup");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(4, 16));
  decipher.setAuthTag(data.subarray(16, 32));
  return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]);
}
export async function storageRequest(route: string, options: RequestInit = {}) {
  const base = process.env.SUPABASE_URL,
    key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key)
    throw new Error("Supabase backup credentials are not configured");
  try {
    const response = await fetch(`${base}/storage/v1${route}`, {
      signal: AbortSignal.timeout(120000),
      ...options,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "User-Agent": "nicokara-ecs-backup/2.0",
        ...options.headers,
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Supabase storage HTTP ${response.status}`);
    }
    return response;
  } catch (error) {
    throw new Error(
      `Storage ${options.method || "GET"} ${route}: ${(error as Error).message}`,
      { cause: error },
    );
  }
}
const digest = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
export async function encryptBackupFile(
  source: string,
  target: string,
  key: Buffer,
) {
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, nonce);
  await writeFile(
    target,
    Buffer.concat([Buffer.from("NKA1"), nonce, Buffer.alloc(16)]),
    { mode: 0o600 },
  );
  await pipeline(
    createReadStream(source),
    cipher,
    createWriteStream(target, { flags: "a" }),
  );
  const handle = await open(target, "r+");
  try {
    await handle.write(cipher.getAuthTag(), 0, 16, 16);
  } finally {
    await handle.close();
  }
  // Verify authentication and plaintext without keeping the entire database in memory.
  const header = Buffer.alloc(32),
    input = await open(target, "r");
  try {
    await input.read(header, 0, 32, 0);
  } finally {
    await input.close();
  }
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(4, 16));
  decipher.setAuthTag(header.subarray(16, 32));
  const hash = createHash("sha256");
  await pipeline(createReadStream(target, { start: 32 }), decipher, hash);
  if (hash.digest("hex") !== (await fileHash(source)))
    throw new Error("Local backup decryption mismatch");
}
export async function uploadBackupFile(
  file: string,
  bucket: string,
  {
    request = storageRequest,
    chunkBytes = 16 * 1024 * 1024,
    log = console.log,
  } = {},
) {
  const bytes = (await stat(file)).size,
    name = path.basename(file),
    parts = [],
    remoteHash = createHash("sha256");
  const handle = await open(file, "r");
  try {
    for (let offset = 0, index = 0; offset < bytes; index++) {
      const buffer = Buffer.alloc(Math.min(chunkBytes, bytes - offset));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead !== buffer.length)
        throw new Error("Backup file changed during upload");
      const object = `database/${name}.part-${String(index).padStart(5, "0")}`,
        sha256 = digest(buffer);
      let downloaded!: Buffer;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await (
            await request(`/object/${bucket}/${object}`, {
              method: "POST",
              headers: {
                "Content-Type": "application/octet-stream",
                "x-upsert": "true",
              },
              body: buffer,
            })
          ).arrayBuffer();
          downloaded = Buffer.from(
            await (
              await request(`/object/authenticated/${bucket}/${object}`)
            ).arrayBuffer(),
          );
          if (digest(downloaded) !== sha256)
            throw new Error("Remote backup checksum mismatch");
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          log(
            `Backup part ${index + 1} retry ${attempt}: ${(error as Error).message}`,
          );
        }
      }
      remoteHash.update(downloaded);
      parts.push({ object, bytes: buffer.length, sha256 });
      offset += buffer.length;
      log(`Backup part ${index + 1} verified (${offset}/${bytes} bytes)`);
    }
  } finally {
    await handle.close();
  }
  const sha256 = await fileHash(file);
  if (remoteHash.digest("hex") !== sha256)
    throw new Error("Remote backup checksum mismatch");
  const manifest = { format: "NKA1-chunks-v1", bytes, sha256, parts };
  const object = `database/${name}.manifest.json`,
    body = JSON.stringify(manifest);
  await (
    await request(`/object/${bucket}/${object}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-upsert": "true" },
      body,
    })
  ).arrayBuffer();
  const remote = await (
    await request(`/object/authenticated/${bucket}/${object}`)
  ).text();
  if (remote !== body) throw new Error("Remote backup manifest mismatch");
  return { object, bytes, sha256, parts: parts.length };
}
export async function pruneRemoteBackups(
  bucket: string,
  { request = storageRequest, keep = 30 } = {},
) {
  const objects: { name: string }[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await (
      await request(`/object/list/${bucket}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: "database",
          limit: 100,
          offset,
          sortBy: { column: "name", order: "desc" },
        }),
      })
    ).json();
    if (!Array.isArray(page)) throw new Error("Invalid backup listing");
    objects.push(...page);
    if (page.length < 100) break;
  }
  const complete = objects.filter((row) =>
    /^atlas-.*\.dump\.enc(?:\.manifest\.json)?$/.test(row.name),
  );
  const obsolete = complete.slice(keep),
    prefixes = [];
  for (const row of obsolete) {
    prefixes.push(`database/${row.name}`);
    if (row.name.endsWith(".manifest.json")) {
      const base = row.name.slice(0, -".manifest.json".length);
      prefixes.push(
        ...objects
          .filter(
            (part) =>
              part.name.startsWith(base + ".part-") &&
              /^\d{5}$/.test(part.name.slice((base + ".part-").length)),
          )
          .map((part) => `database/${part.name}`),
      );
    }
  }
  for (let offset = 0; offset < prefixes.length; offset += 100)
    await request(`/object/${bucket}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: prefixes.slice(offset, offset + 100) }),
    });
}
export async function backup() {
  const directory = process.env.BACKUP_DIR || "/var/lib/nicokara-atlas/backups";
  const key = Buffer.from(
    (
      await readFile(
        process.env.BACKUP_KEY_FILE || "/etc/nicokara-atlas/backup.key",
        "utf8",
      )
    ).trim(),
    "hex",
  );
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const name = `atlas-${new Date().toISOString().replace(/[:.]/g, "-")}.dump.enc`,
    localFile = path.join(directory, name),
    dumpFile = localFile + ".tmp";
  try {
    await writeFile(dumpFile, "", { mode: 0o600 });
    console.log("Backup: exporting PostgreSQL to disk");
    await execute(
      process.env.PG_DUMP || "/usr/pgsql-17/bin/pg_dump",
      ["--format=custom", "--no-owner", "--no-acl", "--file", dumpFile],
      { env: databaseEnvironment(process.env.DATABASE_URL!), timeout: 600000 },
    );
    console.log("Backup: encrypting and verifying local dump");
    await encryptBackupFile(dumpFile, localFile, key);
  } finally {
    await unlink(dumpFile).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  const bucket = process.env.BACKUP_BUCKET || "nicokara-ecs-backups";
  // Bucket is private; privileged credentials never reach the browser.
  try {
    await storageRequest(`/bucket/${bucket}`);
  } catch (error) {
    if (!/HTTP (400|404)/.test((error as Error).message)) throw error;
    await storageRequest("/bucket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: bucket,
        name: bucket,
        public: false,
        file_size_limit: 52428800,
      }),
    });
  }
  const bucketInfo = (await (
    await storageRequest(`/bucket/${bucket}`)
  ).json()) as {
    public: boolean;
    file_size_limit?: number;
  };
  if (bucketInfo.public) throw new Error("Backup bucket must be private");
  const chunkBytes = Math.min(
    16 * 1024 * 1024,
    bucketInfo.file_size_limit || 16 * 1024 * 1024,
  );
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1024)
    throw new Error("Invalid backup bucket file size limit");
  const uploaded = await uploadBackupFile(localFile, bucket, { chunkBytes });
  // Publish success only after every part and manifest has been read back and verified.
  const status = {
    success: true,
    checkedAt: new Date().toISOString(),
    ...uploaded,
    localFile,
    verified: true,
  };
  const statusFile = path.join(directory, "status.json");
  await writeFile(statusFile, JSON.stringify(status, null, 2), { mode: 0o600 });
  // Retention follows successful verification and paginates multipart object listings.
  await pruneRemoteBackups(bucket);
  const files = (await readdir(directory))
    .filter((file) => /^atlas-.*\.dump\.enc$/.test(file))
    .sort()
    .reverse();
  for (const file of files.slice(30)) await unlink(path.join(directory, file));
  return status;
}
export async function main(_args: readonly string[]) {
  try {
    console.log(JSON.stringify(await backup()));
  } catch (error) {
    console.error("Backup failed:", (error as Error).message);
    process.exitCode = 1;
  }
}
if (import.meta.main) await main(process.argv.slice(2));
