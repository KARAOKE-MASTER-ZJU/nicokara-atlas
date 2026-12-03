import type { PoolClient } from "pg";
import type { DatabaseQuery } from "@/infra/db/database.js";
import type { ScheduleRow, ScheduleConfig } from "@/modules/schedules/model.js";

export function disableMissingSubscription(
  db: DatabaseQuery,
  params: [
    id: string,
    message: string | undefined,
    failure: string,
    input: string | undefined,
  ],
) {
  return db.query(
    "UPDATE scheduled_tasks SET enabled=false,requested=false,config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text,'sourceUnavailable',$3::jsonb),updated_at=now() WHERE id=$1 AND kind='subscription' AND config->>'input'=$4",
    params,
  );
}

export function writeSourceInfo(
  db: DatabaseQuery,
  params: [id: string, sourceInfo: string, input: string | undefined],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoError'-'sourceUnavailable'-'sourceInfoPending')||jsonb_build_object('sourceInfo',$2::jsonb),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

export function writeSourceInfoError(
  db: DatabaseQuery,
  params: [id: string, message: string | undefined, input: string | undefined],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=(config-'sourceInfoPending')||jsonb_build_object('sourceInfoError',$2::text),updated_at=now() WHERE id=$1 AND config->>'input'=$3",
    params,
  );
}

export function readInfoPendingTask(db: DatabaseQuery) {
  return db.query<ScheduleRow>(
    "SELECT * FROM scheduled_tasks WHERE kind='subscription' AND config->>'sourceInfoPending'='true' ORDER BY updated_at,id LIMIT 1",
  );
}

export function readAllSubscriptions(db: DatabaseQuery) {
  return db.query<Pick<ScheduleRow, "id" | "config">>(
    "SELECT id,config FROM scheduled_tasks WHERE kind='subscription' ORDER BY created_at",
  );
}

export function readTiming(db: DatabaseQuery) {
  return db.query<{ value: ScheduleConfig }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-frequency'",
  );
}

export function readSubscriptionsEnabled(db: PoolClient) {
  return db.query<{ value: boolean }>(
    "SELECT value FROM schedule_settings WHERE key='subscription-enabled'",
  );
}

export function requestAllSubscriptions(
  db: PoolClient,
  params: [actor: string],
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET requested=true,actor=$1,updated_at=now() WHERE kind='subscription' AND NOT (config ? 'sourceUnavailable') AND COALESCE(last_status,'') NOT IN ('running','submitted') RETURNING id",
    params,
  );
}

export function setAllSubscriptions(
  db: PoolClient,
  enabled: boolean,
  nextAt: string,
  actor: string,
) {
  return db.query<{ id: string }>(
    "UPDATE scheduled_tasks SET enabled=$1,requested=false,next_run_at=$2,actor=$3,updated_at=now() WHERE kind='subscription'" +
      (enabled ? " AND NOT (config ? 'sourceUnavailable')" : "") +
      " RETURNING id",
    [enabled, nextAt, actor],
  );
}

export function writeSubscriptionsEnabled(
  db: PoolClient,
  params: [enabled: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-enabled',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

export function writeSubscriptionTiming(
  db: PoolClient,
  params: [config: string],
) {
  return db.query(
    "INSERT INTO schedule_settings(key,value) VALUES('subscription-frequency',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    params,
  );
}

export function syncSubscriptionTiming(
  db: PoolClient,
  params: [config: string, nextAt: string],
) {
  return db.query(
    "UPDATE scheduled_tasks SET config=config||$1::jsonb,next_run_at=$2,updated_at=now() WHERE kind='subscription' AND (config->>'cadence' IS DISTINCT FROM $1::jsonb->>'cadence' OR config->>'time' IS DISTINCT FROM $1::jsonb->>'time' OR config->>'weekday' IS DISTINCT FROM $1::jsonb->>'weekday')",
    params,
  );
}
