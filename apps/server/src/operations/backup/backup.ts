import { MAX_BACKUP_PARTS, MAX_MANIFEST_BYTES } from "./backup-restore.js";
import { configuredRemote, type BackupStorage } from "./remote-storage.js";
import { databaseEnvironment, runPostgresTool } from "./postgres-tools.js";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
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

/**
 * 在内存中使用 AES-256-GCM 加密备份数据，输出格式为：NKA1(4B) + Nonce(12B) + AuthTag(16B) + 密文
 * @param data 明文备份 Buffer
 * @param key 32 字节加密密钥
 * @returns 带自定义文件头与认证标签的密文 Buffer
 */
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

/**
 * 在内存中解密 NKA1 格式的 AES-256-GCM 备份数据并校验认证标签
 * @param data 密文备份 Buffer
 * @param key 32 字节解密密钥
 * @returns 解密后的明文 Buffer
 */
export function decryptBackup(data: Buffer, key: Buffer) {
  if (data.subarray(0, 4).toString() !== "NKA1")
    throw new Error("Invalid encrypted backup");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(4, 16));
  decipher.setAuthTag(data.subarray(16, 32));
  return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]);
}

/**
 * 计算字节数组的十六进制 SHA-256 摘要
 * @param data 二进制数据
 * @returns SHA-256 十六进制字符串
 */
const digest = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

/**
 * 流式计算本地文件的 SHA-256 摘要，避免整文件读入内存
 * @param file 本地文件路径
 * @returns 文件内容的 SHA-256 十六进制字符串
 */
async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * 流式加密备份文件为 NKA1 格式，并立即回读解密比对 SHA-256 验证完整性
 * @param source 明文 dump 文件路径
 * @param target 输出密文文件路径
 * @param key 32 字节 AES-256-GCM 密钥
 */
export async function encryptBackupFile(
  source: string,
  target: string,
  key: Buffer,
) {
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, nonce);
  // 先写入 32 字节文件头（魔数 + Nonce + 16 字节 AuthTag 占位），文件权限仅属主可读写
  await writeFile(
    target,
    Buffer.concat([Buffer.from("NKA1"), nonce, Buffer.alloc(16)]),
    { mode: 0o600 },
  );
  // 流式加密明文并追加到密文文件尾部
  await pipeline(
    createReadStream(source),
    cipher,
    createWriteStream(target, { flags: "a" }),
  );
  // 加密结束后回填位于偏移 16 处的 16 字节 GCM 认证标签
  const handle = await open(target, "r+");
  try {
    await handle.write(cipher.getAuthTag(), 0, 16, 16);
  } finally {
    await handle.close();
  }
  // 流式回读解密并比对原文件哈希，在不把整库加载进内存的前提下校验密文可用性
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

/** 按块比对远端回读的内容，遇到额外字节立即结束。 */
async function matchesObject(
  storage: BackupStorage,
  object: string,
  expected: Buffer,
) {
  let offset = 0;
  for await (const chunk of await storage.get(object)) {
    if (!expected.subarray(offset, offset + chunk.length).equals(chunk))
      return false;
    offset += chunk.length;
  }
  return offset === expected.length;
}

/** 上传分片并逐一回读校验。最后发布清单，完成的备份才能被恢复和轮换。 */
export async function uploadBackupFile(
  file: string,
  storage: BackupStorage,
  log = console.log,
) {
  const chunkBytes = Math.min(16 * 1024 * 1024, storage.maxObjectBytes);
  const bytes = (await stat(file)).size,
    name = path.basename(file),
    parts = [],
    verifiedHash = createHash("sha256");
  if (Math.ceil(bytes / chunkBytes) > MAX_BACKUP_PARTS)
    throw new Error("Backup exceeds manifest part limit");
  const handle = await open(file, "r");
  try {
    for (let offset = 0, index = 0; offset < bytes; index++) {
      const chunk = Buffer.alloc(Math.min(chunkBytes, bytes - offset));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (bytesRead !== chunk.length)
        throw new Error("Backup file changed during upload");
      const object = `database/${name}.part-${String(index).padStart(5, "0")}`,
        sha256 = digest(chunk);
      for (let attempt = 1; ; attempt++) {
        try {
          await storage.put(object, chunk);
          if (!(await matchesObject(storage, object, chunk)))
            throw new Error("Remote backup checksum mismatch");
          verifiedHash.update(chunk);
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          log(
            `Backup part ${index + 1} retry ${attempt}: ${(error as Error).message}`,
          );
        }
      }
      parts.push({ object, bytes: chunk.length, sha256 });
      offset += chunk.length;
      log(`Backup part ${index + 1} verified (${offset}/${bytes} bytes)`);
    }
  } finally {
    await handle.close();
  }
  const sha256 = await fileHash(file);
  if (verifiedHash.digest("hex") !== sha256)
    throw new Error("Remote backup checksum mismatch");
  const object = `database/${name}.manifest.json`;
  const body = JSON.stringify({
    format: "NKA1-chunks-v1",
    bytes,
    sha256,
    parts,
  });
  if (
    Buffer.byteLength(body) >
    Math.min(storage.maxObjectBytes, MAX_MANIFEST_BYTES)
  )
    throw new Error("Backup manifest exceeds object size limit");
  await storage.put(object, body);
  if (!(await matchesObject(storage, object, Buffer.from(body))))
    throw new Error("Remote backup manifest mismatch");
  return { object, bytes, sha256, parts: parts.length };
}

/** 清理超过保留数量的完整备份及其分片，其他对象不参与计数。 */
export async function pruneRemoteBackups(storage: BackupStorage, keep = 30) {
  const objects = await storage.list("database");
  const obsolete = objects
    .filter((name) =>
      /^database\/atlas-[\w-]+\.dump\.enc(?:\.manifest\.json)?$/.test(name),
    )
    .sort()
    .reverse()
    .slice(keep);
  const remove = [];
  for (const object of obsolete) {
    remove.push(object);
    if (object.endsWith(".manifest.json")) {
      const prefix = object.slice(0, -".manifest.json".length) + ".part-";
      remove.push(
        ...objects.filter(
          (part) =>
            part.startsWith(prefix) &&
            /^\d{5}$/.test(part.slice(prefix.length)),
        ),
      );
    }
  }
  if (remove.length) await storage.remove(remove);
}

/** 只有加密且回读校验成功的文件才以 .dump.enc 发布，按时间从新到旧排列。 */
export async function localBackups(directory: string) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter(
      (file) => file.isFile() && /^atlas-[\w-]+\.dump\.enc$/.test(file.name),
    )
    .map((file) => file.name)
    .sort()
    .reverse();
}

/** 导出并验证本地加密备份，再按配置上传远端。上传失败时保留已验证的本地归档。 */
export async function backup({
  env = process.env,
  execute = runPostgresTool,
  fetcher = fetch,
} = {}) {
  const openRemote = configuredRemote(env, fetcher);
  const directory = env.BACKUP_DIR || "/var/lib/nicokara-atlas/backups";
  const key = Buffer.from(
    (
      await readFile(
        env.BACKUP_KEY_FILE || "/etc/nicokara-atlas/backup.key",
        "utf8",
      )
    ).trim(),
    "hex",
  );
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(
    path.join(
      directory,
      `atlas-${new Date().toISOString().replace(/[:.]/g, "-")}-`,
    ),
  );
  const localFile = temporary + ".dump.enc";
  try {
    const dumpFile = path.join(temporary, "backup.dump"),
      encrypted = path.join(temporary, "backup.enc");
    const dump = await open(dumpFile, "wx", 0o600);
    try {
      console.log("Backup: exporting PostgreSQL to disk");
      await execute(
        env.PG_DUMP || "pg_dump",
        ["--format=custom", "--no-owner", "--no-acl"],
        { env: databaseEnvironment(env), timeout: 600000, output: dump },
      );
    } finally {
      await dump.close();
    }
    console.log("Backup: encrypting and verifying local dump");
    await encryptBackupFile(dumpFile, encrypted, key);
    await unlink(dumpFile);
    await rename(encrypted, localFile);
    for (const file of (await localBackups(directory)).slice(30))
      await rm(path.join(directory, file), { force: true });

    const storage = openRemote
      ? await openRemote({ createIfMissing: true })
      : null;
    const uploaded = storage
      ? await uploadBackupFile(localFile, storage)
      : null;
    const status = {
      success: true,
      checkedAt: new Date().toISOString(),
      localFile,
      verified: true,
      ...uploaded,
    };
    const statusFile = path.join(temporary, "status.json");
    await writeFile(statusFile, JSON.stringify(status, null, 2), {
      mode: 0o600,
    });
    await rename(statusFile, path.join(directory, "status.json"));
    if (storage) await pruneRemoteBackups(storage);
    return status;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/**
 * 命令行入口：执行一次数据库备份并将 JSON 结果输出到标准输出
 * @param _args 命令行参数
 */
export async function main(_args: readonly string[]) {
  try {
    console.log(JSON.stringify(await backup()));
  } catch (error) {
    console.error("Backup failed:", (error as Error).message);
    process.exitCode = 1;
  }
}

// 作为主模块运行时执行备份任务
if (import.meta.main) await main(process.argv.slice(2));
