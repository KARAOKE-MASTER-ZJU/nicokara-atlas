import test from "node:test";
import assert from "node:assert/strict";
import { bilibili } from "../../dist/infra/bilibili/runtime.js";
import { nextResourceStep } from "../../dist/modules/resources/search/runner.js";
import {
  startResourceJobRunner,
  automaticPauseExpired,
} from "../../dist/modules/resources/queue/runner.js";
import { searchResources } from "../../dist/modules/resources/search/lookup.js";
import {
  setSearchRetryTag,
  skippedSongPauseUntil,
  SKIPPED_SONG_PAUSE_MS,
} from "../../dist/modules/resources/search/results.js";
test("failed songs are not automatically retried after the first pass", () => {
  const job = {
    track_ids: ["a", "b"],
    completed: 1,
    retry_track_ids: ["a"],
    retry_completed: 0,
  };
  assert.equal(nextResourceStep(job).trackId, "b");
  job.completed = 2;
  assert.equal(nextResourceStep(job), null);
});
test("runner retries the current song before advancing", async () => {
  const original = bilibili.search;
  const calls = [];
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  const job = {
    id: "job",
    status: "running",
    track_ids: ["a", "b", "c"],
    completed: 0,
    added: 0,
    failures: [],
    retry_track_ids: null,
    retry_completed: 0,
  };
  let library = {
    tracks: job.track_ids.map((id) => ({
      id,
      title: id,
      aliases: [],
      note: "",
      tagIds: [],
    })),
    versions: job.track_ids.map((id) => ({
      id: "v" + id,
      trackId: id,
      displayName: "Singer",
      note: "",
      tagIds: [],
    })),
    videos: [],
    tags: [],
  };
  const query = async (sql, values = []) => {
    if (sql.includes("SET elapsed_seconds=elapsed_seconds"))
      return { rows: [] };
    if (sql.includes("try_advisory")) return { rows: [{ locked: true }] };
    if (sql.includes("SELECT * FROM resource_search_jobs"))
      return { rows: [structuredClone(job)] };
    if (sql.includes("SELECT status"))
      return { rows: [{ status: job.status }] };
    if (sql.includes("SELECT data"))
      return { rows: [{ data: library, version: "v" }] };
    if (sql.includes("SET retry_track_ids")) {
      job.retry_track_ids = JSON.parse(values[1]);
      return { rows: [] };
    }
    if (sql.includes("SET resource_track_ids")) {
      job.resource_track_ids = JSON.parse(values[1]);
      return { rows: [] };
    }
    if (sql.includes("UPDATE library_state")) {
      library = structuredClone(values[0]);
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO library_history")) return { rows: [] };
    if (sql.includes("failures=COALESCE")) {
      if (sql.includes("|| $4")) {
        job.completed = values[1];
        job.failures.push(...JSON.parse(values[3]));
        return { rows: [] };
      }
      const retry = sql.includes("SET retry_completed");
      job[retry ? "retry_completed" : "completed"] = values[1];
      const id = values[3];
      job.failures = job.failures.filter((f) => f.trackId !== id);
      if (sql.includes("|| $3")) job.failures.push(...JSON.parse(values[2]));
      return { rows: [] };
    }
    if (sql.includes("SET completed")) {
      job.completed = values[1];
      return { rows: [] };
    }
    if (sql.includes("SET status='completed'")) {
      job.status = "completed";
      finish();
      return { rows: [] };
    }
    if (
      sql.includes("SET current_title") ||
      sql.includes("SET status='running'")
    )
      return { rows: [{ id: "job" }] };
    if (
      ["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) ||
      sql.includes("advisory_unlock")
    )
      return { rows: [] };
    throw new Error("Unexpected SQL " + sql);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  bilibili.search = async (request) => {
    const title = request.keyword;
    calls.push(title);
    const failed =
      (title === "c" && calls.filter((t) => t === "c").length <= 2) ||
      (title === "a" && calls.filter((t) => t === "a").length === 1);
    return {
      status: failed ? 502 : 200,
      body: { success: !failed, items: [], message: "test failure" },
    };
  };
  const timer = startResourceJobRunner(pool, { wait: async () => {} });
  try {
    await Promise.race([
      done,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Runner timeout")), 1500),
      ),
    ]);
    assert.deepEqual(calls, ["a", "a", "b", "c", "c", "c"]);
    assert.equal(job.completed, 3);
    assert.deepEqual(job.failures, []);
    assert.deepEqual(library.tracks[0].tagIds, []);
    assert.deepEqual(library.tracks[1].tagIds, []);
    assert.deepEqual(library.tracks[2].tagIds, []);
  } finally {
    clearInterval(timer);
    bilibili.search = original;
  }
});
test("failed and rejected requests make three attempts", async () => {
  const original = bilibili.search;
  try {
    for (const searchRejected of [false, true]) {
      let calls = 0;
      bilibili.search = async () => {
        calls++;
        return {
          status: 502,
          body: { success: false, message: "failure", searchRejected },
        };
      };
      await assert.rejects(
        searchResources(
          { keyword: "Song", signal: new AbortController().signal },
          {},
          { wait: async () => {} },
        ),
        (error) => error.message === "failure" && error.attempts === 3,
      );
      assert.equal(calls, 3);
    }
  } finally {
    bilibili.search = original;
  }
});

test("partial metadata gets three attempts and retains completed candidates for durable saving", async () => {
  const original = bilibili.search;
  let calls = 0;
  const items = [
    {
      bvid: "BVgood",
      parts: [{ page: 1, part: "Song" }],
      metadataComplete: true,
    },
    { bvid: "BVfailed", parts: [], metadataComplete: false },
  ];
  bilibili.search = async () => {
    calls++;
    return { status: 200, body: { success: true, incomplete: true, items } };
  };
  try {
    await assert.rejects(
      searchResources(
        { keyword: "Song", signal: new AbortController().signal },
        {},
        { wait: async () => {} },
      ),
      (error) => {
        assert.equal(error.attempts, 3);
        assert.deepEqual(error.partialResult.items, items);
        return true;
      },
    );
    assert.equal(calls, 3);
  } finally {
    bilibili.search = original;
  }
});
test("retry tags are scoped to songs, deduplicated and cleared after recovery", () => {
  const data = {
    tags: [],
    tracks: [
      { id: "a", tagIds: ["manual"] },
      { id: "b", tagIds: [] },
    ],
  };
  assert.ok(setSearchRetryTag(data, "a", true));
  assert.equal(setSearchRetryTag(data, "a", true), false);
  assert.equal(data.tags[0].scope, "track");
  assert.deepEqual(data.tracks[1].tagIds, []);
  assert.ok(setSearchRetryTag(data, "a", false));
  assert.deepEqual(data.tracks[0].tagIds, ["manual"]);
  assert.equal(setSearchRetryTag(data, "missing", true), false);
});

test("five consecutive skips pause for ten minutes; success resets the streak", () => {
  const now = 1000,
    job = {
      track_ids: Array.from({ length: 11 }, (_, i) => String(i)),
      failures: [],
    };
  for (let i = 0; i < 11; i++) {
    const pause = skippedSongPauseUntil(job, i, now);
    assert.equal(
      pause,
      i === 4 || i === 9 ? new Date(now + 600000).toISOString() : null,
    );
    job.failures.push({ trackId: String(i) });
  }
  job.failures = job.failures.filter((f) => f.trackId !== "5");
  assert.equal(skippedSongPauseUntil(job, 9, now), null);
  assert.equal(
    skippedSongPauseUntil(job, 10, now),
    new Date(now + 600000).toISOString(),
  );
  const paused = {
    status: "paused",
    retry_not_before: new Date(now + 600000).toISOString(),
  };
  assert.equal(automaticPauseExpired(paused, now + 599999), false);
  assert.equal(automaticPauseExpired(paused, now + 600000), true);
  assert.equal(
    automaticPauseExpired({ status: "paused" }, now + 999999),
    false,
  );
});

test("three failures pause without advancing; expiry retries the same song before the next", async () => {
  const original = bilibili.search,
    calls = [];
  let clock = 1000;
  const job = {
    id: "cooldown",
    status: "running",
    track_ids: ["a", "b", "c", "d", "e", "f"],
    completed: 0,
    added: 0,
    failures: [],
  };
  let library = {
    tracks: job.track_ids.map((id) => ({
      id,
      title: id,
      aliases: [],
      tagIds: [],
    })),
    versions: job.track_ids.map((id) => ({
      id: "v" + id,
      trackId: id,
      displayName: "Singer",
      tagIds: [],
    })),
    tags: [],
    videos: [],
  };
  const query = async (sql, values = []) => {
    if (sql.includes("SET elapsed_seconds=elapsed_seconds"))
      return { rows: [] };
    if (sql.includes("try_advisory")) return { rows: [{ locked: true }] };
    if (sql.includes("SELECT * FROM resource_search_jobs"))
      return { rows: [structuredClone(job)] };
    if (sql.includes("SELECT status"))
      return { rows: [{ status: job.status }] };
    if (sql.includes("SELECT data"))
      return { rows: [{ data: library, version: "v" }] };
    if (sql.includes("UPDATE library_state")) {
      library = structuredClone(values[0]);
      return { rows: [] };
    }
    if (
      sql.includes("SET resource_track_ids") ||
      sql.includes("INSERT INTO library_history")
    )
      return { rows: [] };
    if (sql.includes("failures=COALESCE")) {
      job.completed = values[1];
      if (sql.includes("|| $4")) {
        job.failures.push(...JSON.parse(values[3]));
        job.retry_not_before = values[4];
        if (values[4]) job.status = "paused";
      }
      return { rows: [] };
    }
    if (sql.includes("SET status='queued'")) {
      assert.equal(job.status, "paused");
      job.status = "queued";
      job.retry_not_before = null;
      return { rows: [{ id: job.id }] };
    }
    if (sql.includes("SET status='running'")) {
      job.status = "running";
      return { rows: [{ id: job.id }] };
    }
    if (sql.includes("SET status='completed'")) {
      job.status = "completed";
      return { rows: [] };
    }
    if (sql.includes("SET current_title")) return { rows: [{ id: job.id }] };
    if (
      ["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) ||
      sql.includes("advisory_unlock")
    )
      return { rows: [] };
    throw Error("Unexpected SQL " + sql);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  bilibili.search = async (request) => {
    const title = request.keyword;
    calls.push(title);
    return {
      status: calls.length > 3 ? 200 : 502,
      body: { success: calls.length > 3, items: [], message: "failure" },
    };
  };
  const timer = startResourceJobRunner(pool, {
    now: () => clock,
    tickIntervalMs: 10,
    wait: async () => {},
  });
  const until = async (predicate) => {
    const deadline = Date.now() + 1000;
    while (!predicate() && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 5));
    assert.ok(predicate());
  };
  try {
    await until(() => job.status === "paused");
    assert.equal(job.completed, 0);
    assert.equal(job.failures[0].attempts, 3);
    assert.equal(nextResourceStep(job).trackId, "a");
    assert.equal(
      new Date(job.retry_not_before).getTime(),
      clock + SKIPPED_SONG_PAUSE_MS,
    );
    clock += SKIPPED_SONG_PAUSE_MS - 1;
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(calls, ["a", "a", "a"]);
    clock++;
    await until(() => job.status === "completed");
    assert.deepEqual(calls, ["a", "a", "a", "a", "b", "c", "d", "e", "f"]);
    assert.equal(job.completed, 6);
  } finally {
    clearInterval(timer);
    bilibili.search = original;
  }
});

test("cancellation during retry delay prevents another attempt", async () => {
  const original = bilibili.search,
    controller = new AbortController();
  let calls = 0;
  const delays = [];
  bilibili.search = async () => {
    calls++;
    return { status: 502, body: { success: false } };
  };
  try {
    await assert.rejects(
      searchResources(
        { keyword: "Song", signal: controller.signal },
        {},
        {
          wait: async (ms, signal) => {
            delays.push(ms);
            controller.abort();
            signal.throwIfAborted();
          },
        },
      ),
      { name: "AbortError" },
    );
    assert.equal(calls, 1);
    assert.deepEqual(delays, [5000]);
  } finally {
    bilibili.search = original;
  }
});
test("invalid requests fail without retries", async () => {
  const original = bilibili.search;
  let calls = 0;
  bilibili.search = async () => {
    calls++;
    return { status: 400, body: { success: false, message: "invalid" } };
  };
  try {
    await assert.rejects(
      searchResources(
        { keyword: "Song", signal: new AbortController().signal },
        {},
      ),
      (error) => error.attempts === 1,
    );
    assert.equal(calls, 1);
  } finally {
    bilibili.search = original;
  }
});
