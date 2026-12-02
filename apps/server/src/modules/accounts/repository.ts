import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { DatabaseQuery } from "../../infra/db/database.js";
import type { AccountIdentity, Actor, UserAccount } from "./model.js";

export async function findUserSession(
  db: DatabaseQuery,
  hash: string,
): Promise<UserAccount | undefined> {
  return (
    await db.query<UserAccount>(
      "SELECT p.id,p.username,p.must_change_password FROM user_sessions s JOIN profiles p ON p.id=s.profile_id WHERE s.token_hash=$1 AND s.expires_at>now()",
      [hash],
    )
  ).rows[0];
}

export async function insertUser(
  db: DatabaseQuery,
  id: string,
  name: string,
  hash: string,
): Promise<AccountIdentity | undefined> {
  return (
    await db.query<AccountIdentity>(
      "INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES ($1,$2,$3,false) ON CONFLICT (lower(username)) DO NOTHING RETURNING id,username",
      [id, name, hash],
    )
  ).rows[0];
}

export async function findUserForLogin(
  db: DatabaseQuery,
  name: string,
): Promise<(UserAccount & { password_hash: string | null }) | undefined> {
  return (
    await db.query<UserAccount & { password_hash: string | null }>(
      "SELECT id,username,password_hash,must_change_password FROM profiles WHERE lower(username)=lower($1)",
      [name],
    )
  ).rows[0];
}

export async function clearExpiredUserSessions(db: DatabaseQuery) {
  await db.query("DELETE FROM user_sessions WHERE expires_at<now()");
}

export async function insertUserSession(
  db: DatabaseQuery,
  hash: string,
  accountId: string,
) {
  await db.query(
    "INSERT INTO user_sessions(token_hash,profile_id,expires_at) VALUES ($1,$2,now()+interval '30 days')",
    [hash, accountId],
  );
}

export async function findLockedPassword(
  client: PoolClient,
  accountId: string,
) {
  return (
    await client.query<{ password_hash: string | null }>(
      "SELECT password_hash FROM profiles WHERE id=$1 FOR UPDATE",
      [accountId],
    )
  ).rows[0];
}

export async function updateUserPassword(
  client: PoolClient,
  accountId: string,
  hash: string,
) {
  await client.query(
    "UPDATE profiles SET password_hash=$2,must_change_password=false WHERE id=$1",
    [accountId, hash],
  );
}

export async function deleteAccountSessions(
  client: PoolClient,
  accountId: string,
) {
  await client.query("DELETE FROM user_sessions WHERE profile_id=$1", [
    accountId,
  ]);
}

export async function deleteUserSession(db: DatabaseQuery, hash: string) {
  await db.query("DELETE FROM user_sessions WHERE token_hash=$1", [hash]);
}

export async function findAdminForLogin(db: DatabaseQuery, email: string) {
  return (
    await db.query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM admins WHERE lower(email) = lower($1) AND enabled",
      [email],
    )
  ).rows[0];
}

export async function clearExpiredAdminSessions(db: DatabaseQuery) {
  await db.query("DELETE FROM admin_sessions WHERE expires_at < now()");
}

export async function insertAdminSession(
  db: DatabaseQuery,
  hash: string,
  adminId: string,
) {
  await db.query(
    "INSERT INTO admin_sessions(token_hash, admin_id, expires_at) VALUES ($1,$2,now()+interval '8 hours')",
    [hash, adminId],
  );
}

export async function hasAdminSession(db: DatabaseQuery, hash: string) {
  const result = await db.query(
    "SELECT 1 FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at > now() AND a.enabled",
    [hash],
  );
  return result.rows.length > 0;
}

export async function findAdminActor(db: DatabaseQuery, hash: string) {
  return (
    await db.query<{ id: string; email: string }>(
      "SELECT a.id,a.email FROM admin_sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.enabled",
      [hash],
    )
  ).rows[0];
}

export const auditSchema = `CREATE TABLE IF NOT EXISTS account_activity (
 id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
 actor_id text NOT NULL, actor_name text NOT NULL, actor_kind text NOT NULL,
 action text NOT NULL, details jsonb NOT NULL);
 CREATE INDEX IF NOT EXISTS account_activity_time ON account_activity(created_at DESC);
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS actor jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS track_actors jsonb NOT NULL DEFAULT '{}';`;

export async function recordActivity(
  client: PoolClient,
  actor: Actor | null | undefined,
  action: string,
  details: unknown,
) {
  if (!actor) return;
  await client.query(
    "INSERT INTO account_activity(id,actor_id,actor_name,actor_kind,action,details) VALUES($1,$2,$3,$4,$5,$6)",
    [
      randomUUID(),
      actor.id,
      actor.username,
      actor.kind || "user",
      action,
      JSON.stringify(details),
    ],
  );
}
