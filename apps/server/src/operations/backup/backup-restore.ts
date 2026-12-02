import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash, createDecipheriv } from "node:crypto";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { storageRequest } from "./backup.js";

interface Part {
  object: string;
  bytes: number;
  sha256: string;
}
interface Status extends Part {
  parts?: number;
}
interface Manifest {
  format: string;
  bytes: number;
  sha256: string;
  parts: Part[];
}
type Storage = typeof storageRequest;

const sha256Pattern = /^[a-f0-9]{64}$/;
const validSize = (value: number) => Number.isSafeInteger(value) && value > 0;

function validateStatus(status: Status) {
  const match =
    /^(database\/atlas-[A-Za-z0-9_-]+\.dump\.enc)(\.manifest\.json)?$/.exec(
      status?.object || "",
    );
  if (
    !match ||
    !validSize(status.bytes) ||
    status.bytes < 32 ||
    !sha256Pattern.test(status.sha256 || "")
  )
    throw new Error("Invalid backup status");
  return { base: match[1], multipart: !!match[2] };
}

function validateManifest(manifest: Manifest, status: Status, base: string) {
  if (
    manifest?.format !== "NKA1-chunks-v1" ||
    manifest.bytes !== status.bytes ||
    manifest.sha256 !== status.sha256 ||
    !Array.isArray(manifest.parts) ||
    !manifest.parts.length ||
    manifest.parts.length > 100000 ||
    (status.parts !== undefined && status.parts !== manifest.parts.length)
  )
    throw new Error("Invalid backup manifest");
  let bytes = 0;
  for (const [index, part] of manifest.parts.entries()) {
    if (
      part?.object !== `${base}.part-${String(index).padStart(5, "0")}` ||
      !validSize(part.bytes) ||
      !sha256Pattern.test(part.sha256 || "")
    )
      throw new Error("Invalid backup manifest part or order");
    bytes += part.bytes;
    if (!Number.isSafeInteger(bytes) || bytes > status.bytes)
      throw new Error("Invalid backup manifest size");
  }
  if (bytes !== status.bytes) throw new Error("Invalid backup manifest size");
  return manifest.parts;
}

async function readManifest(response: Response): Promise<Manifest> {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body!) {
    bytes += chunk.length;
    if (bytes > 16 * 1024 * 1024)
      throw new Error("Backup manifest exceeds size limit");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function downloadBackup(
  status: Status,
  bucket: string,
  target: string,
  request: Storage,
) {
  const { base, multipart } = validateStatus(status);
  if (!/^[A-Za-z0-9_-]+$/.test(bucket || ""))
    throw new Error("Invalid backup bucket");
  const get = async (object: string) => {
    const response = await request(`/object/authenticated/${bucket}/${object}`);
    if (!response.ok || !response.body)
      throw new Error(`Backup download failed: HTTP ${response.status}`);
    return response;
  };
  const parts = multipart
    ? validateManifest(
        await readManifest(await get(status.object)),
        status,
        base,
      )
    : [{ object: status.object, bytes: status.bytes, sha256: status.sha256 }];
  const completeHash = createHash("sha256");
  let total = 0;
  for (const [index, part] of parts.entries()) {
    const response = await get(part.object),
      hash = createHash("sha256");
    let bytes = 0;
    await pipeline(
      response.body!,
      async function* (source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > part.bytes) throw new Error("Backup part size mismatch");
          hash.update(chunk);
          completeHash.update(chunk);
          yield chunk;
        }
        if (bytes !== part.bytes) throw new Error("Backup part size mismatch");
        if (hash.digest("hex") !== part.sha256)
          throw new Error("Backup part checksum mismatch");
      },
      createWriteStream(target, {
        flags: index === 0 ? "wx" : "a",
        mode: 0o600,
      }),
    );
    total += bytes;
  }
  if (total !== status.bytes || completeHash.digest("hex") !== status.sha256)
    throw new Error("Downloaded backup checksum mismatch");
}

async function decryptFile(source: string, target: string, key: Buffer) {
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  const handle = await open(source, "r"),
    header = Buffer.alloc(32);
  try {
    const { bytesRead } = await handle.read(header, 0, 32, 0);
    if (bytesRead !== 32 || header.subarray(0, 4).toString() !== "NKA1")
      throw new Error("Invalid encrypted backup");
  } finally {
    await handle.close();
  }
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(4, 16));
  decipher.setAuthTag(header.subarray(16, 32));
  await pipeline(
    createReadStream(source, { start: 32 }),
    decipher,
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
  );
}

// The consumer can see plaintext only after all hashes and GCM authentication pass.
// A private, unique directory also isolates simultaneous restore attempts.
export async function withBackupDump<T>(
  {
    status,
    bucket,
    directory,
    key,
    request = storageRequest,
  }: {
    status: Status;
    bucket: string;
    directory: string;
    key: Buffer;
    request?: Storage;
  },
  consume: (file: string) => Promise<T>,
) {
  validateStatus(status);
  if (!Buffer.isBuffer(key) || key.length !== 32)
    throw new Error("Backup key must contain 32 bytes");
  const root = path.resolve(directory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(path.join(root, "restore-"));
  if (!path.resolve(temporary).startsWith(root + path.sep))
    throw new Error("Invalid restore temporary directory");
  try {
    const encrypted = path.join(temporary, "backup.enc"),
      dump = path.join(temporary, "backup.dump");
    await downloadBackup(status, bucket, encrypted, request);
    await decryptFile(encrypted, dump, key);
    return await consume(dump);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
