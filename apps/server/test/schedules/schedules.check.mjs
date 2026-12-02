import test from "node:test";
import assert from "node:assert/strict";
import {
  validateSchedule,
  nextScheduleTime,
} from "../../dist/modules/schedules/configuration.js";
import { runScheduledTask } from "../../dist/modules/schedules/run-task.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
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
