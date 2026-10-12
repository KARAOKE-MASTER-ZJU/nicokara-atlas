import {randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import bcrypt from 'bcryptjs';
const scrypt = promisify(scryptCallback);
export const tokenHash = value => createHash('sha256').update(value).digest('hex');
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64, {N:32768,r:8,p:3,maxmem:64*1024*1024});
  return `scrypt-v2:${salt}:${key.toString('hex')}`;
}
export async function verifyPassword(password, encoded) {
  if (/^\$2[aby]\$/.test(encoded || '')) return bcrypt.compare(password, encoded);
  if (!/^scrypt(?:-v2)?:/.test(encoded || '')) return false;
  const [, salt, hash] = encoded.split(':');
  const expected = Buffer.from(hash || '', 'hex');
  const actual = await scrypt(password, salt, 64, encoded.startsWith('scrypt-v2:') ? {N:32768,r:8,p:3,maxmem:64*1024*1024} : {});
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export async function loginAdmin(pool, email, password) {
  if (typeof email !== 'string' || typeof password !== 'string' || password.length > 1024) throw Object.assign(new Error('邮箱或密码错误'), {status: 401});
  const admin = (await pool.query('SELECT id, password_hash FROM admins WHERE lower(email) = lower($1) AND enabled', [email.trim()])).rows[0];
  if (!admin || !await verifyPassword(password, admin.password_hash)) {
    if (!admin) await scrypt(password, 'invalid-admin-timing', 64);
    throw Object.assign(new Error('邮箱或密码错误'), {status: 401});
  }
  const token = randomBytes(32).toString('base64url');
  await pool.query("DELETE FROM admin_sessions WHERE expires_at < now()");
  await pool.query("INSERT INTO admin_sessions(token_hash, admin_id, expires_at) VALUES ($1,$2,now()+interval '8 hours')", [tokenHash(token), admin.id]);
  return {access_token: token, expires_in: 28800};
}
export async function isAdmin(pool, token) {
  if (!token || typeof token !== 'string' || token.length > 256) return false;
  const result = await pool.query('SELECT 1 FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at > now() AND a.enabled', [tokenHash(token)]);
  return result.rows.length > 0;
}
