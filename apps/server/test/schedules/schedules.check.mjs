import test from "node:test";
import assert from "node:assert/strict";
import {
  validateSchedule,
  nextScheduleTime,
  saveSchedule,
  controlSchedule,
  seedMetadataSchedules,
} from "../../dist/domains/schedules/service.js";
import {
  runScheduledTask,
  refreshSubmittedSchedules,
  scheduleTick,
} from "../../dist/domains/schedules/dispatcher.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
test("deleting a subscription only removes its scheduled configuration and preserves library data", async () => {
  const queries = [],
    task = {
      id: "sub",
      kind: "subscription",
      config: {},
      last_status: "completed",
    };
  const client = {
    release() {},
    async query(sql, args) {
      queries.push({ sql, args });
      return {
        rows: sql.startsWith("SELECT * FROM scheduled_tasks") ? [task] : [],
      };
    },
  };
  await controlSchedule(
    { connect: async () => client },
    { id: "sub", action: "delete" },
    null,
  );
  assert.deepEqual(
    queries.filter((q) => q.sql.startsWith("DELETE")).map((q) => q.sql),
    ["DELETE FROM scheduled_tasks WHERE id=$1"],
  );
  assert(
    !queries.some((q) =>
      /library_state|resource_search_jobs|videos|tracks/.test(q.sql),
    ),
  );
});
test("Beijing schedule boundaries roll strictly into the future", () => {
  assert.equal(
    nextScheduleTime(
      { cadence: "daily", time: "00:00" },
      "2026-10-12T15:59:59Z",
    ),
    "2026-10-12T16:00:00.000Z",
  );
  assert.equal(
    nextScheduleTime(
      { cadence: "daily", time: "00:00" },
      "2026-10-12T16:00:00Z",
    ),
    "2026-10-13T16:00:00.000Z",
  );
  assert.equal(
    nextScheduleTime(
      { cadence: "weekly", time: "00:00", weekday: 1 },
      "2026-10-11T16:00:00Z",
    ),
    "2026-10-18T16:00:00.000Z",
  );
  assert.equal(
    nextScheduleTime(
      { cadence: "weekly", time: "03:30", weekday: 3 },
      "2026-10-12T00:00:00Z",
    ),
    "2026-10-13T19:30:00.000Z",
  );
  assert.equal(
    nextScheduleTime({ cadence: "hourly" }, "2026-12-31T15:59:59Z"),
    "2026-12-31T16:00:00.000Z",
  );
});
test("shared subscription timing updates the shared setting and every subscription together", async () => {
  const queries = [],
    client = {
      query: async (sql, values) => {
        queries.push({ sql, values });
        return { rows: [] };
      },
      release() {},
    };
  const result = await saveSchedule(
    { connect: async () => client },
    {
      kind: "subscription",
      sharedTiming: true,
      config: { cadence: "daily", time: "04:30", weekday: 1 },
    },
    { id: "test" },
  );
  assert.deepEqual(result.config, {
    cadence: "daily",
    time: "04:30",
    weekday: 1,
  });
  assert(
    queries.some((q) => q.sql.startsWith("INSERT INTO schedule_settings")),
  );
  const update = queries.find((q) =>
    q.sql.startsWith("UPDATE scheduled_tasks"),
  );
  assert(update.sql.includes("kind='subscription'"));
  assert.equal(JSON.parse(update.values[0]).time, "04:30");
  await assert.rejects(
    saveSchedule(
      { connect: async () => client },
      {
        kind: "subscription",
        sharedTiming: true,
        config: { cadence: "daily", time: "24:00" },
      },
      { id: "test" },
    ),
    /时间/,
  );
});
test("initial 05:00 migration preserves weekly days and pause state, converts legacy hourly to daily", async () => {
  const tasks = [
      {
        id: "weekly",
        config: { cadence: "weekly", weekday: 3, time: "00:00" },
        enabled: false,
      },
      {
        id: "legacy",
        config: { cadence: "hourly", weekday: 1, time: "03:00" },
        enabled: true,
      },
    ],
    queries = [];
  const client = {
    release() {},
    query: async (sql, values = []) => {
      queries.push({ sql, values });
      if (sql === "SELECT id,config FROM scheduled_tasks FOR UPDATE")
        return { rows: structuredClone(tasks) };
      return { rows: [] };
    },
  };
  await seedMetadataSchedules({ connect: async () => client });
  const updates = queries.filter((q) =>
    q.sql.startsWith("UPDATE scheduled_tasks SET config=$2"),
  );
  assert.equal(updates.length, 2);
  const weekly = JSON.parse(updates[0].values[1]),
    hourly = JSON.parse(updates[1].values[1]);
  assert.equal(weekly.time, "05:00");
  assert.equal(weekly.weekday, 3);
  assert.equal(weekly.cadence, "weekly");
  assert.equal(hourly.cadence, "daily");
  assert(updates.every((q) => !q.sql.includes("enabled=")));
  assert(queries.some((q) => q.sql.includes("VALUES('unified-0500-v1')")));
});
test("subscription pause and update act on the whole group without affecting fixed tasks", async () => {
  const queries = [],
    client = {
      query: async (sql, values) => {
        queries.push({ sql, values });
        return {
          rows: sql.startsWith("UPDATE scheduled_tasks")
            ? [{ id: "one" }, { id: "two" }]
            : [],
        };
      },
      release() {},
    };
  const pool = { connect: async () => client };
  const paused = await controlSchedule(
    pool,
    { scope: "subscriptions", action: "disable" },
    { id: "test" },
  );
  assert.equal(paused.count, 2);
  assert(
    queries
      .find((q) => q.sql.startsWith("UPDATE scheduled_tasks"))
      .sql.includes("kind='subscription'"),
  );
  assert(
    queries.some(
      (q) => q.sql.includes("subscription-enabled") && q.values[0] === "false",
    ),
  );
  queries.length = 0;
  const updated = await controlSchedule(
    pool,
    { scope: "subscriptions", action: "run" },
    { id: "test" },
  );
  assert.equal(updated.count, 2);
  assert(
    queries
      .find((q) => q.sql.startsWith("UPDATE scheduled_tasks"))
      .sql.includes("NOT IN ('running','submitted')"),
  );
  assert(!queries.some((q) => q.sql.includes("subscription-enabled")));
  assert.match(
    queries.find((q) => q.sql.startsWith("UPDATE scheduled_tasks")).sql,
    /NOT \(config \? 'sourceUnavailable'\)/,
  );
  queries.length = 0;
  await controlSchedule(
    pool,
    { scope: "subscriptions", action: "enable" },
    { id: "test" },
  );
  assert.match(
    queries.find((q) => q.sql.startsWith("UPDATE scheduled_tasks")).sql,
    /NOT \(config \? 'sourceUnavailable'\)/,
  );
});

test("deleted source metadata ends a scheduled run without creating an import job", async () => {
  const result = await runScheduledTask(
    {
      query() {
        throw Error("must not enqueue");
      },
    },
    { kind: "subscription", config: {} },
    {
      refreshInfo: async () => ({
        code: "SOURCE_NOT_FOUND",
        error: "合集不存在或已删除",
      }),
    },
  );
  assert.equal(result.status, "failed");
  assert.match(result.summary, /停止自动更新/);
});

test("terminal import failure stops its subscription and cannot become a successful scheduled run", async () => {
  const task = {
      id: "s",
      kind: "subscription",
      config: { input: "https://space.bilibili.com/123/lists/456?type=season" },
      last_result: { queue: "resource", jobIds: ["j"] },
    },
    queries = [];
  const pool = {
    query: async (sql, values) => {
      queries.push({ sql, values });
      if (sql.startsWith("SELECT *")) return { rows: [task] };
      if (sql.startsWith("SELECT status"))
        return {
          rows: [
            {
              status: "failed",
              failures: [
                {
                  code: "SOURCE_NOT_FOUND",
                  message: "合集已删除",
                  upstreamCode: -404,
                },
              ],
            },
          ],
        };
      return { rows: [] };
    },
  };
  await refreshSubmittedSchedules(pool);
  assert(queries.some((q) => q.sql.includes("enabled=false,requested=false")));
  const update = queries.find((q) =>
    q.sql.startsWith("UPDATE scheduled_tasks SET last_status"),
  );
  assert.equal(update.values[1], "failed");
  assert.equal(JSON.parse(update.values[2]).status, "failed");
  assert.match(JSON.parse(update.values[2]).summary, /停止自动更新/);
  const selections = [];
  await scheduleTick({
    query: async (sql) => {
      selections.push(sql);
      return { rows: [] };
    },
  });
  assert.match(
    selections.find((sql) => sql.includes("next_run_at<=now()")),
    /NOT \(config \? 'sourceUnavailable'\)/,
  );
});
test("only supported sources and valid schedules can be saved", () => {
  const base = {
    name: "test",
    kind: "metadata",
    config: { cadence: "weekly", time: "04:00", weekday: 3, source: "fuji" },
  };
  assert.equal(validateSchedule(base).config.source, "fuji");
  for (const config of [
    { source: "arbitrary-file" },
    { cadence: "never" },
    { cadence: "hourly" },
    { time: "24:00" },
    { weekday: 7 },
  ])
    assert.throws(() =>
      validateSchedule({ ...base, config: { ...base.config, ...config } }),
    );
  assert.throws(() =>
    validateSchedule({
      ...base,
      kind: "subscription",
      config: {
        ...base.config,
        input: "https://evil.example/video/BV1fpv6BaEHD/",
      },
    }),
  );
  assert.throws(() =>
    validateSchedule({
      ...base,
      kind: "subscription",
      config: {
        ...base.config,
        input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
      },
    }),
  );
  assert.equal(
    validateSchedule({
      ...base,
      kind: "subscription",
      config: {
        ...base.config,
        input: "https://space.bilibili.com/123/favlist?fid=456",
      },
    }).config.sourceKind,
    "favorite",
  );
  for (const input of [
    "123",
    "https://space.bilibili.com/123",
    "https://space.bilibili.com/123/upload/video",
  ]) {
    const config = validateSchedule({
      ...base,
      kind: "subscription",
      config: { ...base.config, input, sourceKind: "favorite" },
    }).config;
    assert.equal(config.sourceKind, "uploader");
    assert.equal(config.input, input);
  }
});

test("UP subscription saves pending metadata and shared timing without waiting for upstream, then submits the uploader", async () => {
  let saved, queued;
  const info = {
    kind: "uploader",
    title: "UP 的全部视频",
    ownerId: "123",
    ownerName: "UP",
    count: 42,
  };
  const query = async (sql, args) => {
    if (sql.includes("key='subscription-frequency'"))
      return {
        rows: [{ value: { cadence: "daily", time: "05:00", weekday: 1 } }],
      };
    if (sql.includes("key='subscription-enabled'"))
      return { rows: [{ value: false }] };
    if (sql.startsWith("SELECT count(*)")) return { rows: [{ count: 0 }] };
    if (sql.startsWith("INSERT INTO scheduled_tasks")) {
      saved = {
        id: args[0],
        kind: args[2],
        config: JSON.parse(args[3]),
        enabled: args[6],
      };
      return { rows: [saved] };
    }
    if (sql.startsWith("INSERT INTO resource_search_jobs")) {
      queued = { id: args[0], source: JSON.parse(args[1]) };
      return { rows: [queued] };
    }
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  await saveSchedule(
    pool,
    {
      name: "UP subscription",
      kind: "subscription",
      config: {
        input: "123",
        cadence: "weekly",
        time: "02:00",
        sourceInfo: { title: "untrusted" },
      },
    },
    null,
  );
  assert.equal(saved.config.sourceInfo, undefined);
  assert.equal(saved.config.sourceInfoPending, true);
  assert.equal(saved.config.sourceKind, "uploader");
  assert.equal(saved.config.time, "05:00");
  assert.equal(saved.enabled, false);
  const result = await runScheduledTask(pool, saved, {
    refreshInfo: async () => ({ sourceInfo: info }),
  });
  assert.equal(result.status, "submitted");
  assert.deepEqual(result.jobIds, [queued.id]);
  assert.deepEqual(queued.source, { kind: "uploader", input: "123" });
});
test("metadata uses allowlisted executor; scans ignore unsupported URLs", async () => {
  let source;
  const result = await runScheduledTask(
    null,
    { kind: "metadata", config: { source: "llfans" } },
    {
      runMetadata: async (value) => {
        source = value;
      },
    },
  );
  assert.equal(source, "llfans");
  assert.equal(result.status, "completed");
  const empty = await runScheduledTask(
    {
      query: async () => ({
        rows: [{ data: { videos: [{ id: "x", url: "https://example.com" }] } }],
      }),
    },
    { kind: "scan" },
  );
  assert.equal(empty.status, "completed");
  assert.match(empty.summary, /暂无/);
  const unavailable = await runScheduledTask(
    {
      query: async () => ({
        rows: [
          {
            data: {
              videos: [
                {
                  id: "x",
                  url: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
                  available: false,
                },
              ],
            },
          },
        ],
      }),
    },
    { kind: "scan" },
  );
  assert.equal(unavailable.status, "completed");
  assert.match(unavailable.summary, /暂无/);
});
test("schedule API requires login and rejects cross-site mutation", async () => {
  const api = createTestApp({ query: async () => ({ rows: [] }) });
  for (const method of ["GET", "POST"])
    assert.equal(
      (
        await api.inject({
          url: "https://atlas.test/api/schedules",
          method,
          ...(method === "POST"
            ? { headers: { "Content-Type": "application/json" }, payload: "{}" }
            : {}),
        })
      ).statusCode,
      401,
    );
  assert.equal(
    (
      await api.inject({
        url: "https://atlas.test/api/schedules",
        method: "POST",
        headers: {
          host: "atlas.test",
          "x-forwarded-proto": "https",
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        payload: "{}",
      })
    ).statusCode,
    403,
  );
});

test("scheduled scan queues public and owner-only resources but excludes other unavailable resources", async () => {
  const url = "https://www.bilibili.com/video/BV1fpv6BaEHD/";
  const data = {
    videos: [
      { id: "public", url, tagIds: [] },
      {
        id: "private",
        url: url + "?p=2",
        available: false,
        tagIds: ["resource-unavailable"],
        resourceCheck: { status: "unavailable", reasonCode: "owner_only" },
      },
      {
        id: "deleted",
        url,
        available: false,
        tagIds: ["resource-unavailable"],
      },
      {
        id: "unsupported",
        url: "https://example.com",
        available: false,
        resourceCheck: { reasonCode: "owner_only" },
      },
    ],
  };
  let items;
  const query = async (sql, args) => {
    if (sql.startsWith("SELECT data")) return { rows: [{ data }] };
    if (sql.startsWith("INSERT INTO resource_check_jobs")) {
      items = JSON.parse(args[1]);
      return { rows: [{ id: args[0], items, status: "queued", completed: 0 }] };
    }
    return { rows: [] };
  };
  const result = await runScheduledTask(
    { query, connect: async () => ({ query, release() {} }) },
    { kind: "scan" },
  );
  assert.equal(result.status, "submitted");
  assert.equal(result.queue, "check");
  assert.equal(result.jobIds.length, 1);
  assert.deepEqual(
    items.flatMap((item) => item.resources.map((resource) => resource.videoId)),
    ["public", "private"],
  );
});
