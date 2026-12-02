import "../../../../tests/helpers/test-database-env.mjs";
// All tables are connection-local TEMP tables in a guarded disposable database.
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import {
  scheduleSchema,
  saveSchedule,
  controlSchedule,
  listSchedules,
  seedMetadataSchedules,
} from "../../dist/domains/schedules/service.js";
import {
  scheduleTick,
  refreshSubmittedSchedules,
  runScheduledTask,
} from "../../dist/domains/schedules/dispatcher.js";
import { resourceCheckSchema } from "../../dist/modules/resources/checks/repository.js";
const pool = createPool(),
  client = await pool.connect();
try {
  await client.query(
    scheduleSchema.replaceAll(
      "CREATE TABLE IF NOT EXISTS",
      "CREATE TEMP TABLE",
    ),
  );
  await client.query(`CREATE TEMP TABLE account_activity(id uuid,actor_id text,actor_name text,actor_kind text,action text,details jsonb);
 CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb);
 CREATE TEMP TABLE resource_search_jobs(id text PRIMARY KEY,status text,source jsonb,job_type text,track_ids jsonb,cursor jsonb,total int,resource_track_ids jsonb,created_at timestamptz,actor jsonb,failures jsonb NOT NULL DEFAULT '[]');`);
  await client.query(
    resourceCheckSchema.replace(
      "CREATE TABLE IF NOT EXISTS",
      "CREATE TEMP TABLE",
    ),
  );
  const query = (...args) => client.query(...args),
    isolated = { query, connect: async () => ({ query, release() {} }) };
  const actor = {
    id: "schedule-test",
    username: "schedule test",
    kind: "user",
  };
  await seedMetadataSchedules(isolated);
  await seedMetadataSchedules(isolated);
  assert.equal((await listSchedules(isolated)).tasks.length, 4);
  await assert.rejects(
    controlSchedule(isolated, { id: "default-fuji", action: "delete" }, actor),
    /固定任务/,
  );
  await seedMetadataSchedules(isolated);
  assert.equal(
    (await listSchedules(isolated)).tasks.length,
    4,
    "fixed defaults remain unique",
  );
  await query("UPDATE scheduled_tasks SET enabled=false");
  const task = await saveSchedule(
    isolated,
    {
      id: "default-scan",
      name: "资源检查测试",
      kind: "scan",
      config: { cadence: "daily", time: "04:00" },
    },
    actor,
  );
  assert.equal(task.actor, undefined);
  await controlSchedule(isolated, { id: task.id, action: "disable" }, actor);
  assert.equal(await scheduleTick(isolated), false);
  await controlSchedule(isolated, { id: task.id, action: "run" }, actor);
  let ran = 0;
  assert.equal(
    await scheduleTick(isolated, {
      runTask: async (_pool, row) => {
        ran++;
        assert.equal(row.actor.id, actor.id);
        return { status: "completed", summary: "test" };
      },
    }),
    true,
  );
  assert.equal(ran, 1);
  assert.equal(await scheduleTick(isolated), false);
  await query(
    "UPDATE scheduled_tasks SET enabled=true,next_run_at=now()-interval '1 minute' WHERE id=$1",
    [task.id],
  );
  await scheduleTick(isolated, {
    runTask: async () => {
      throw Error("simulated failure");
    },
  });
  let row = (
    await query("SELECT * FROM scheduled_tasks WHERE id=$1", [task.id])
  ).rows[0];
  assert.equal(row.last_status, "failed");
  assert(row.next_run_at > new Date());
  await query("INSERT INTO library_state VALUES('main',$1)", [
    JSON.stringify({
      videos: [
        {
          id: "v",
          title: "test",
          url: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
        },
      ],
    }),
  ]);
  const scan = await runScheduledTask(isolated, { kind: "scan", actor });
  assert.equal(scan.status, "submitted");
  const scanAgain = await runScheduledTask(isolated, { kind: "scan", actor });
  assert.deepEqual(
    scanAgain.jobIds,
    scan.jobIds,
    "active scans reuse existing queue",
  );
  await query(
    "UPDATE scheduled_tasks SET last_status='submitted',last_result=$2 WHERE id=$1",
    [task.id, JSON.stringify(scan)],
  );
  await assert.rejects(
    controlSchedule(isolated, { id: task.id, action: "run" }, actor),
    /仍在执行/,
  );
  await assert.rejects(
    saveSchedule(isolated, { ...task, config: task.config }, actor),
    /执行结束/,
  );
  await refreshSubmittedSchedules(isolated);
  assert.equal(
    (
      await query("SELECT last_status FROM scheduled_tasks WHERE id=$1", [
        task.id,
      ])
    ).rows[0].last_status,
    "submitted",
  );
  await query("UPDATE resource_check_jobs SET status='completed'");
  await refreshSubmittedSchedules(isolated);
  assert.equal(
    (
      await query("SELECT last_status FROM scheduled_tasks WHERE id=$1", [
        task.id,
      ])
    ).rows[0].last_status,
    "completed",
  );
  const config = {
    sourceKind: "favorite",
    input: "https://space.bilibili.com/123/favlist?fid=456",
  };
  const subscription = await runScheduledTask(
    isolated,
    { kind: "subscription", config, actor },
    { refreshInfo: async () => ({}) },
  );
  const second = await runScheduledTask(
    isolated,
    { kind: "subscription", config, actor },
    { refreshInfo: async () => ({}) },
  );
  assert.deepEqual(second.jobIds, subscription.jobIds);
  assert.equal(
    (await query("SELECT count(*)::int n FROM resource_search_jobs")).rows[0].n,
    1,
  );
  await query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,next_run_at,last_status,last_result) VALUES('missing','missing','subscription',$1,now(),'submitted',$2)",
    [
      JSON.stringify({ ...config, cadence: "daily", time: "05:00" }),
      JSON.stringify(subscription),
    ],
  );
  await query("UPDATE resource_search_jobs SET status='failed',failures=$1", [
    JSON.stringify([
      { code: "SOURCE_NOT_FOUND", message: "合集已删除", upstreamCode: -404 },
    ]),
  ]);
  await refreshSubmittedSchedules(isolated);
  const missing = (
    await query("SELECT * FROM scheduled_tasks WHERE id='missing'")
  ).rows[0];
  assert.equal(missing.enabled, false);
  assert.equal(missing.last_status, "failed");
  assert.equal(missing.config.sourceUnavailable.code, "SOURCE_NOT_FOUND");
  await controlSchedule(
    isolated,
    { scope: "subscriptions", action: "enable" },
    actor,
  );
  await controlSchedule(
    isolated,
    { scope: "subscriptions", action: "run" },
    actor,
  );
  const stillMissing = (
    await query("SELECT * FROM scheduled_tasks WHERE id='missing'")
  ).rows[0];
  assert.equal(stillMissing.enabled, false);
  assert.equal(stillMissing.requested, false);
  await assert.rejects(
    controlSchedule(isolated, { id: task.id, action: "delete" }, actor),
    /固定任务/,
  );
  console.log(
    "TEMP PostgreSQL checks passed: persistence, seed migration, manual/disabled execution, failure recovery, scan and subscription deduplication, queued completion.",
  );
} finally {
  client.release();
  await pool.end();
}
