import {
  refreshPendingSubscriptionInfo,
  refreshSubscriptionInfo,
} from "../../dist/modules/schedules/subscriptions/info.js";
import "../../../../tests/helpers/test-database-env.mjs";
// All tables are connection-local TEMP tables in a guarded disposable database.
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import { scheduleSchema } from "../../dist/modules/schedules/repository.js";
import {
  saveSchedule,
  controlSchedule,
  listSchedules,
} from "../../dist/modules/schedules/service.js";
import { seedMetadataSchedules } from "../../dist/modules/schedules/seed.js";
import { createScheduleDispatcher } from "../../dist/modules/schedules/dispatcher.js";
import { refreshSubmittedSchedules } from "../../dist/modules/schedules/execution-results.js";
import { runScheduledTask } from "../../dist/modules/schedules/run-task.js";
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
  await query(
    "INSERT INTO scheduled_tasks(id,name,kind,config,enabled,next_run_at) VALUES ('default-llfans','LL','metadata',$1,false,now()), ('default-bandori','Bandori','metadata',$2,true,now())",
    [
      { source: "llfans", cadence: "weekly", weekday: 3, time: "00:00" },
      { source: "bandori", cadence: "hourly", weekday: 1, time: "03:00" },
    ],
  );
  await seedMetadataSchedules(isolated);
  const seeded = (await listSchedules(isolated)).tasks;
  const legacyWeekly = seeded.find((task) => task.id === "default-llfans");
  const legacyHourly = seeded.find((task) => task.id === "default-bandori");
  assert.deepEqual(
    [
      legacyWeekly.enabled,
      legacyWeekly.config.cadence,
      legacyWeekly.config.weekday,
      legacyWeekly.config.time,
    ],
    [false, "weekly", 3, "05:00"],
  );
  assert.deepEqual(
    [
      legacyHourly.enabled,
      legacyHourly.config.cadence,
      legacyHourly.config.time,
    ],
    [true, "daily", "05:00"],
  );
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
  let ran = 0;
  const dispatcher = createScheduleDispatcher(isolated, {
    runTask: async (_pool, row) => {
      ran++;
      assert.equal(row.actor.id, actor.id);
      return { status: "completed", summary: "test" };
    },
  });
  assert.equal(await dispatcher.tick(), false);
  await controlSchedule(isolated, { id: task.id, action: "run" }, actor);
  assert.equal(await dispatcher.tick(), true);
  assert.equal(ran, 1);
  assert.equal(await dispatcher.tick(), false);
  await dispatcher.drain();
  await query(
    "UPDATE scheduled_tasks SET enabled=true,next_run_at=now()-interval '1 minute' WHERE id=$1",
    [task.id],
  );
  const failingWorker = createScheduleDispatcher(isolated, {
    runTask: async () => {
      throw Error("simulated failure");
    },
  });
  await failingWorker.tick();
  await failingWorker.drain();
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
  await verifySubscriptionGroup(isolated, query, actor);
  console.log(
    "TEMP PostgreSQL checks passed: persistence, seed migration, manual/disabled execution, failure recovery, scan and subscription deduplication, queued completion.",
  );
} finally {
  client.release();
  await pool.end();
}

async function verifySubscriptionGroup(pool, query, actor) {
  const fixed = async () =>
    (await listSchedules(pool)).tasks.filter(
      (task) => task.kind !== "subscription",
    );
  const before = await fixed();
  await controlSchedule(
    pool,
    { scope: "subscriptions", action: "disable" },
    actor,
  );
  const subscribe = (name, input) =>
    saveSchedule(
      pool,
      {
        kind: "subscription",
        name,
        config: {
          cadence: "weekly",
          time: "02:00",
          input,
          sourceInfo: { title: "untrusted" },
        },
      },
      actor,
    );
  const first = await subscribe("First upload feed", "123");
  assert.equal(first.enabled, false);
  assert.equal(first.config.sourceInfo, undefined);
  assert.equal(first.config.sourceInfoPending, true);
  assert.equal(first.config.time, "05:00");

  // A saved subscription can be refreshed after a restart, even when paused.
  async function refreshInfo(db, row) {
    return refreshSubscriptionInfo(db, row, {
      resolveInfo: async (input) => ({
        title: "UP " + input,
        kind: "uploader",
        ownerName: "UP",
        ownerId: input,
        count: 42,
        collectedAt: "2024-01-01T00:00:00Z",
      }),
    });
  }
  await refreshPendingSubscriptionInfo(pool, { refreshInfo });
  const refreshed = (await listSchedules(pool)).tasks.find(
    (task) => task.id === first.id,
  );
  assert.equal(refreshed.config.sourceInfo.title, "UP 123");
  assert.equal(refreshed.enabled, false);
  const second = await subscribe("Second upload feed", "456");
  const subscriptions = async () =>
    (await listSchedules(pool)).tasks.filter(
      (task) => task.id === first.id || task.id === second.id,
    );
  await assert.rejects(
    saveSchedule(
      pool,
      {
        sharedTiming: true,
        kind: "subscription",
        config: { cadence: "daily", time: "24:00" },
      },
      actor,
    ),
    /时间/,
  );
  const config = { cadence: "weekly", weekday: 5, time: "04:30" };
  await saveSchedule(
    pool,
    { kind: "subscription", sharedTiming: true, config },
    actor,
  );
  assert.deepEqual((await listSchedules(pool)).subscriptionTiming, config);
  for (const task of await subscriptions()) {
    assert.deepEqual(
      [task.config.time, task.config.weekday, task.config.cadence],
      ["04:30", 5, "weekly"],
    );
  }
  await controlSchedule(
    pool,
    { scope: "subscriptions", action: "enable" },
    actor,
  );
  assert((await subscriptions()).every((row) => row.enabled));
  await controlSchedule(pool, { scope: "subscriptions", action: "run" }, actor);
  const requested = await query(
    "SELECT id FROM scheduled_tasks WHERE requested AND kind='subscription' ORDER BY id",
  );
  assert.deepEqual(
    requested.rows.map((row) => row.id).sort(),
    [first.id, second.id].sort(),
  );
  const savedLibrary = await query(
    "SELECT data FROM library_state WHERE id='main'",
  );
  await controlSchedule(pool, { id: first.id, action: "delete" }, actor);
  assert.deepEqual(
    (await subscriptions()).map((task) => task.id),
    [second.id],
  );
  const remainingLibrary = await query(
    "SELECT data FROM library_state WHERE id='main'",
  );
  assert.deepEqual(remainingLibrary.rows, savedLibrary.rows);
  assert.deepEqual(await fixed(), before);
}
