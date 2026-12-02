import test from "node:test";
import assert from "node:assert/strict";
import { createResourceJob } from "../../dist/modules/resources/search/submit.js";
import {
  latestResourceJob,
  cancelResourceJob,
} from "../../dist/modules/resources/queue/control.js";
import { resourceJobSchema } from "../../dist/modules/resources/queue/repository.js";
import { startResourceJobRunner } from "../../dist/modules/resources/queue/runner.js";

function queuePool(initial = []) {
  const jobs = structuredClone(initial),
    starts = [],
    activities = [];
  const query = async (sql, values = []) => {
    if (sql.includes("pg_try_advisory_lock"))
      return { rows: [{ locked: true }] };
    if (sql.includes("SELECT data"))
      return {
        rows: [{ data: { tracks: [{ id: "a" }, { id: "b" }, { id: "c" }] } }],
      };
    if (sql.startsWith("INSERT INTO resource_search_jobs")) {
      const job = {
        id: values[0],
        status: "queued",
        track_ids: JSON.parse(values[1]),
        completed: 0,
        failures: [],
        retry_track_ids: null,
        retry_completed: 0,
      };
      jobs.push(job);
      return { rows: [structuredClone(job)] };
    }
    if (sql.includes("SELECT * FROM resource_search_jobs WHERE status")) {
      const selectingReady = sql.includes("retry_not_before<=");
      const rank = (j) =>
        j.status === "running" ? 0 : j.status === "queued" ? 1 : 2;
      const ordered = jobs
        .filter((j) =>
          selectingReady
            ? j.status === "running" ||
              j.status === "queued" ||
              (j.status === "paused" &&
                j.retry_not_before &&
                new Date(j.retry_not_before) <= new Date(values[0]))
            : ["queued", "running", "paused"].includes(j.status),
        )
        .sort((a, b) =>
          selectingReady
            ? Number(b.status === "running") - Number(a.status === "running")
            : rank(a) - rank(b),
        );
      return {
        rows: structuredClone(
          sql.includes("LIMIT 1") ? ordered.slice(0, 1) : ordered,
        ),
      };
    }
    if (sql.includes("ORDER BY created_at DESC"))
      return { rows: structuredClone(jobs.slice(-1)) };
    if (sql === "SELECT * FROM resource_search_jobs WHERE id=$1")
      return { rows: structuredClone(jobs.filter((j) => j.id === values[0])) };
    const job = jobs.find((j) => j.id === values[0]);
    if (sql.includes("INSERT INTO account_activity")) {
      activities.push({ actor: values[2], details: JSON.parse(values[5]) });
      return { rows: [] };
    }
    if (sql.includes("SET actor=$2")) {
      job.actor = JSON.parse(values[1]);
      job.track_actors = JSON.parse(values[2]);
      return { rows: [] };
    }
    if (sql.includes("SET track_actors=$2")) {
      job.track_actors = JSON.parse(values[1]);
      return { rows: [] };
    }
    if (sql.includes("SET track_ids=$2")) {
      job.track_ids = JSON.parse(values[1]);
      return { rows: [structuredClone(job)] };
    }
    if (sql.includes("SET status='running'")) {
      job.status = "running";
      starts.push(job.id);
      return { rows: [{ id: job.id }] };
    }
    if (sql.includes("SET status='cancelled'")) {
      job.status = "cancelled";
      return { rows: [structuredClone(job)] };
    }
    if (sql.includes("SET retry_track_ids")) {
      job.retry_track_ids = JSON.parse(values[1]);
      return { rows: [] };
    }
    if (sql.includes("SET status='completed'")) {
      job.status = "completed";
      return { rows: [] };
    }
    if (
      ["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) ||
      sql.includes("advisory")
    )
      return { rows: [] };
    throw new Error("Unexpected query " + sql);
  };
  return {
    jobs,
    starts,
    activities,
    query,
    connect: async () => ({ query, release() {} }),
  };
}

test("submitting during an active search merges waiting songs and deduplicates active songs", async () => {
  const pool = queuePool([
    { id: "current", status: "running", track_ids: ["a"] },
  ]);
  const next = await createResourceJob(pool, ["b", "b"]);
  const third = await createResourceJob(pool, ["a", "b", "c"]);
  assert.equal(next.id, "current");
  assert.equal(next.id, third.id);
  assert.equal(next.status, "running");
  assert.deepEqual(next.track_ids, ["a", "b"]);
  await assert.rejects(createResourceJob(pool, ["missing"]), { status: 400 });
  const state = await latestResourceJob(pool);
  assert.equal(state.id, "current");
  assert.deepEqual(state.queued_jobs, []);
  assert.deepEqual(state.track_ids, ["a", "b", "c"]);
  await cancelResourceJob(pool, next.id);
  assert.deepEqual((await latestResourceJob(pool)).queued_jobs, []);
  assert.equal(pool.jobs[0].status, "cancelled");
  assert.match(
    resourceJobSchema,
    /DROP INDEX IF EXISTS one_active_resource_job/,
  );
  assert.match(resourceJobSchema, /WHERE status='running'/);
});
test("existing waiting jobs consolidate in order and duplicate active submissions reuse the current job", async () => {
  const pool = queuePool([
    { id: "current", status: "running", track_ids: ["a"] },
    { id: "first", status: "queued", track_ids: ["b", "a"], completed: 0 },
    { id: "second", status: "queued", track_ids: ["b", "c"], completed: 0 },
  ]);
  const merged = await createResourceJob(pool, ["c"]);
  assert.equal(merged.id, "current");
  assert.deepEqual(merged.track_ids, ["a", "b", "c"]);
  assert.equal(pool.jobs[1].status, "cancelled");
  assert.equal(pool.jobs[2].status, "cancelled");
  const only = queuePool([
    { id: "current", status: "running", track_ids: ["a"] },
  ]);
  assert.equal((await createResourceJob(only, ["a"])).id, "current");
  assert.equal(only.jobs.length, 1);
});

test("runner resumes the running job before queued work, then automatically starts the next job", async () => {
  const finished = (id) => ({
    id,
    status: "queued",
    track_ids: [],
    completed: 0,
    failures: [],
    retry_track_ids: [],
    retry_completed: 0,
  });
  const pool = queuePool([
    finished("waiting"),
    { ...finished("running"), status: "running" },
  ]);
  const timer = startResourceJobRunner(pool);
  try {
    const deadline = Date.now() + 5000;
    while (
      pool.jobs.some((j) => j.status !== "completed") &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(pool.starts, ["running", "waiting"]);
    assert.ok(pool.jobs.every((j) => j.status === "completed"));
    assert.deepEqual((await latestResourceJob(pool)).queued_jobs, []);
  } finally {
    clearInterval(timer);
  }
});
test("paused job stays visible without blocking runnable queued work", async () => {
  const pool = queuePool([
    { id: "paused", status: "paused", track_ids: ["a"], completed: 0 },
    {
      id: "waiting",
      status: "queued",
      track_ids: [],
      completed: 0,
      failures: [],
      retry_track_ids: [],
      retry_completed: 0,
    },
  ]);
  const before = await latestResourceJob(pool);
  assert.equal(before.id, "waiting");
  assert.equal(before.queued_jobs[0].status, "paused");
  const timer = startResourceJobRunner(pool, { tickIntervalMs: 5 });
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(pool.starts, ["waiting"]);
    assert.equal(pool.jobs[1].status, "completed");
    const state = await latestResourceJob(pool);
    assert.equal(state.status, "paused");
    assert.equal(state.queued_jobs.length, 0);
  } finally {
    clearInterval(timer);
  }
});
test("merged queue preserves each song submitting account and never exposes it in public status", async () => {
  const pool = queuePool([
    { id: "running", status: "running", track_ids: ["a"] },
  ]);
  await createResourceJob(pool, ["b"], { id: "u1", username: "Alice" });
  await createResourceJob(pool, ["b", "c"], { id: "u2", username: "Bob" });
  const waiting = pool.jobs[0];
  assert.equal(waiting.track_actors.b.username, "Alice");
  assert.equal(waiting.track_actors.c.username, "Bob");
  assert.equal(pool.activities.length, 2);
  const state = await latestResourceJob(pool);
  assert.equal("actor" in state, false);
  assert.equal("track_actors" in state, false);
  assert.deepEqual(state.queued_jobs, []);
});
