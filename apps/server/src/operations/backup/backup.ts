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

/**
 * 将 PostgreSQL 连接串拆解为 pg_dump/pg_restore 可识别的 PG* 环境变量
 * @param connectionString PostgreSQL 连接字符串
 * @returns 合并当前进程环境后的环境变量字典
 */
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
 * 使用服务端密钥向 Supabase Storage API 发起带超时的请求
 * @param route Storage v1 接口路径（以 / 开头）
 * @param options fetch 请求配置
 * @returns HTTP 2xx 响应对象；失败时附带方法与路径上下文抛错
 */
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

/**
 * 将加密后的本地备份分片上传至对象存储，逐片回读校验后再上传并校验 manifest 清单
 * @param file 本地密文备份文件路径
 * @param bucket 目标存储桶名称
 * @param options 可选的请求实现、分片大小（默认 16MB）与日志输出函数
 * @returns 上传并校验完成后的 manifest 对象路径、总字节数、整文件 SHA-256 与分片数
 */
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
    // 按 chunkBytes 切分上传，每个分片最多重试 3 次并下载回读比对 SHA-256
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
  // 校验所有已回读分片拼接后的整文件哈希是否与本地一致
  const sha256 = await fileHash(file);
  if (remoteHash.digest("hex") !== sha256)
    throw new Error("Remote backup checksum mismatch");
  // 所有分片验证无误后再写入并回读校验 manifest，作为该次备份完整可用的提交点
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

/**
 * 清理远端存储桶中超出保留数量的旧备份（含对应的所有分片对象）
 * @param bucket 目标存储桶名称
 * @param options 可选的请求实现与保留份数（默认保留最近 30 份）
 */
export async function pruneRemoteBackups(
  bucket: string,
  { request = storageRequest, keep = 30 } = {},
) {
  // 分页拉取 database/ 下的全部对象（按名称倒序，即时间戳从新到旧）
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
  // 识别完整备份入口（单文件旧格式 .dump.enc 或分片清单 .manifest.json）
  const complete = objects.filter((row) =>
    /^atlas-.*\.dump\.enc(?:\.manifest\.json)?$/.test(row.name),
  );
  // 收集超出保留份数的过期备份及其关联分片路径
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
  // 按每批最多 100 个对象调用批量删除接口
  for (let offset = 0; offset < prefixes.length; offset += 100)
    await request(`/object/${bucket}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: prefixes.slice(offset, offset + 100) }),
    });
}

/**
 * 执行一次完整的数据库备份：导出 pg_dump、本地加密校验、上传远端私有桶、记录状态并清理过期备份
 * @returns 本次备份的状态摘要对象（同步写入本地 status.json）
 */
export async function backup() {
  const directory = process.env.BACKUP_DIR || "/var/lib/nicokara-atlas/backups";
  // 读取 32 字节（64 位十六进制）加密密钥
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
  // 导出明文 dump 并立即加密验证，无论成败都删除临时明文文件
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
  // 确保远端私有备份桶存在；特权凭据仅在服务端使用，不暴露给浏览器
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
  // 强校验目标桶必须为私有，并按桶单文件大小上限计算分片体积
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
  // 仅当所有分片和清单均回读校验通过后，才写入 status.json 标记备份成功
  const status = {
    success: true,
    checkedAt: new Date().toISOString(),
    ...uploaded,
    localFile,
    verified: true,
  };
  const statusFile = path.join(directory, "status.json");
  await writeFile(statusFile, JSON.stringify(status, null, 2), { mode: 0o600 });
  // 新备份验证成功后，再清理远端和本地超出 30 份的过期备份
  await pruneRemoteBackups(bucket);
  const files = (await readdir(directory))
    .filter((file) => /^atlas-.*\.dump\.enc$/.test(file))
    .sort()
    .reverse();
  for (const file of files.slice(30)) await unlink(path.join(directory, file));
  return status;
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
