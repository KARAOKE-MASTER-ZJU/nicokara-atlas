import {randomUUID} from 'node:crypto';
export const auditSchema=`CREATE TABLE IF NOT EXISTS account_activity (
 id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
 actor_id text NOT NULL, actor_name text NOT NULL, actor_kind text NOT NULL,
 action text NOT NULL, details jsonb NOT NULL);
 CREATE INDEX IF NOT EXISTS account_activity_time ON account_activity(created_at DESC);
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS actor jsonb;
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS track_actors jsonb NOT NULL DEFAULT '{}';`;
export async function recordActivity(client,actor,action,details){
 if(!actor)return;
 await client.query('INSERT INTO account_activity(id,actor_id,actor_name,actor_kind,action,details) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),actor.id,actor.username,actor.kind||'user',action,JSON.stringify(details)]);
}
