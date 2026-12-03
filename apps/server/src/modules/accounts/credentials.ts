import {
  randomBytes,
  createHash,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import type { ScryptOptions } from "node:crypto";
import { promisify } from "node:util";
import bcrypt from "bcryptjs";

// Promise 化的 scrypt 密钥派生函数
export const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  keyLength: number,
  options?: ScryptOptions,
) => Promise<Buffer>;

/**
 * 计算会话令牌的 SHA-256 十六进制摘要
 * @param value 原始会话令牌
 * @returns 64 位十六进制哈希字符串
 */
export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * 使用 scrypt-v2 参数为明文密码生成加盐哈希
 * @param password 明文密码
 * @returns 形如 `scrypt-v2:<salt>:<hash>` 的存储串
 */
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt-v2:${salt}:${key.toString("hex")}`;
}

/**
 * 校验明文密码与库中哈希是否匹配，兼容 bcrypt、旧版 scrypt 与 scrypt-v2
 * @param password 待校验的明文密码
 * @param encoded 数据库中存储的密码哈希串
 * @returns 密码是否匹配
 */
export async function verifyPassword(password: string, encoded: string | null) {
  const stored = encoded || "";
  // 兼容历史迁移账号使用的 bcrypt 哈希
  if (/^\$2[aby]\$/.test(stored)) return bcrypt.compare(password, stored);
  if (!/^scrypt(?:-v2)?:/.test(stored)) return false;
  // 按格式拆分盐值与摘要，并区分 scrypt-v2 与旧版默认参数
  const [, salt, hash] = stored.split(":");
  const expected = Buffer.from(hash || "", "hex");
  const actual = await scrypt(
    password,
    salt,
    64,
    stored.startsWith("scrypt-v2:")
      ? { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
      : {},
  );
  // 使用常量时间比较防止时序侧信道泄露
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
