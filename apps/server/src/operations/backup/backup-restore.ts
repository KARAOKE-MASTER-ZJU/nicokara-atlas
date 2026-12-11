import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash, createDecipheriv } from "node:crypto";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { storageRequest } from "./backup.js";

// 单个备份分片或单文件对象的元信息
interface Part {
  object: string;
  bytes: number;
  sha256: string;
}
// 本地 status.json 中描述远端备份状态的字段
interface Status extends Part {
  parts?: number;
}
// 远端分片备份清单文件（.manifest.json）结构
interface Manifest {
  format: string;
  bytes: number;
  sha256: string;
  parts: Part[];
}
type Storage = typeof storageRequest;

const sha256Pattern = /^[a-f0-9]{64}$/;
const validSize = (value: number) => Number.isSafeInteger(value) && value > 0;

/**
 * 校验备份状态对象中的路径格式、体积下限（至少含 32 字节加密头）及 SHA-256 格式
 * @param status 备份状态记录
 * @returns 基础对象前缀与是否为分片清单模式
 */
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

/**
 * 严格校验分片清单的格式版本、分片命名连续性、累计大小与整文件哈希一致性
 * @param manifest 下载解析后的 manifest 清单
 * @param status 预期的备份状态记录
 * @param base 备份对象基础前缀
 * @returns 校验通过的分片元信息数组
 */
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
  // 逐片校验序号连续性与哈希格式，并防整数溢出地累加总字节数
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

/**
 * 读取并解析远端 manifest 响应体（上限 16MB，防止异常大清单耗尽内存）
 * @param response 对象存储返回的 HTTP 响应
 * @returns 解析后的 Manifest 对象
 */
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

/**
 * 从对象存储流式下载备份（兼容单文件与分片格式），边下边验每片与整文件的大小和 SHA-256
 * @param status 备份状态记录
 * @param bucket 存储桶名称
 * @param target 合并写入的目标密文文件路径
 * @param request 对象存储请求函数
 */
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
  // 分片模式先下载并校验 manifest，单文件模式直接构造单片列表
  const parts = multipart
    ? validateManifest(
        await readManifest(await get(status.object)),
        status,
        base,
      )
    : [{ object: status.object, bytes: status.bytes, sha256: status.sha256 }];
  const completeHash = createHash("sha256");
  let total = 0;
  // 按序流式下载各分片，首片以 wx 独占创建文件，后续分片追加写入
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
  // 全部分片落盘后校验整文件总字节数与整体 SHA-256
  if (total !== status.bytes || completeHash.digest("hex") !== status.sha256)
    throw new Error("Downloaded backup checksum mismatch");
}

/**
 * 流式解密 NKA1 格式的 AES-256-GCM 密文文件并校验认证标签
 * @param source 密文文件路径
 * @param target 明文 dump 输出路径（独占创建，权限 0600）
 * @param key 32 字节解密密钥
 */
async function decryptFile(source: string, target: string, key: Buffer) {
  if (key.length !== 32) throw new Error("Backup key must contain 32 bytes");
  // 读取前 32 字节文件头：魔数(4B) + Nonce(12B) + AuthTag(16B)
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

/**
 * 在隔离临时目录中下载、校验并解密远端备份，将明文 dump 路径交给回调使用，结束时自动清理临时目录
 * @param options 恢复配置（备份状态、存储桶、临时根目录、32 字节密钥及可选请求函数）
 * @param consume 接收明文 dump 文件路径的业务回调
 * @returns 回调函数的返回值
 */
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
  // 在限定目录内创建本次恢复专用的受限权限临时目录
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
    // 无论恢复成败都彻底删除明文与密文临时文件
    await rm(temporary, { recursive: true, force: true });
  }
}
