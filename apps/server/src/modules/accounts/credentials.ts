import {
  randomBytes,
  createHash,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import type { ScryptOptions } from "node:crypto";
import { promisify } from "node:util";
import bcrypt from "bcryptjs";

export const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  keyLength: number,
  options?: ScryptOptions,
) => Promise<Buffer>;

export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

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

export async function verifyPassword(password: string, encoded: string | null) {
  const stored = encoded || "";
  if (/^\$2[aby]\$/.test(stored)) return bcrypt.compare(password, stored);
  if (!/^scrypt(?:-v2)?:/.test(stored)) return false;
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
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
