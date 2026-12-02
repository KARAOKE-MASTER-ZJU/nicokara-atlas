import test from "node:test";
import assert from "node:assert/strict";
import { bilibili, searchBilibili } from "../../dist/infra/bilibili/runtime.js";
import {
  cancelResourceJob,
  setResourceJobPaused,
} from "../../dist/modules/resources/queue/control.js";
import { startResourceJobRunner } from "../../dist/modules/resources/queue/runner.js";
import { nextResourceStep } from "../../dist/modules/resources/search/runner.js";
for (const action of ["cancel", "pause"])
  test(
    action +
      " aborts an in-flight request and does not advance or import the interrupted song",
    async () => {
      const oldFetch = bilibili.search;
      let status = "running",
        aborted = false,
        searchStarted;
      const started = new Promise((resolve) => (searchStarted = resolve));
      const pool = {
        connect: async () => ({
          query: async (sql) =>
            sql.includes("try_advisory")
              ? { rows: [{ locked: true }] }
              : sql.includes("SELECT *")
                ? {
                    rows: [
                      { id: "job", status, completed: 0, track_ids: ["t"] },
                    ],
                  }
                : sql.includes("SET status='running'")
                  ? { rows: [{ id: "job" }] }
                  : { rows: [] },
          release() {},
        }),
        query: async (sql) => {
          if (sql.includes("SET status='cancelled'")) {
            status = "cancelled";
            return { rows: [{ id: "job", status }] };
          }
          if (sql.includes("SET status='paused'")) {
            status = "paused";
            return { rows: [{ id: "job", status }] };
          }
          if (sql === "SELECT * FROM resource_search_jobs WHERE id=$1")
            return {
              rows: [{ id: "job", status, completed: 0, track_ids: ["t"] }],
            };
          if (sql === "SELECT status FROM resource_search_jobs WHERE id=$1")
            return { rows: [{ status }] };
          if (sql.includes("SELECT data"))
            return {
              rows: [{ data: { tracks: [{ id: "t", title: "Song" }] } }],
            };
          if (sql.includes("SET current_title"))
            return { rows: [{ id: "job" }] };
          throw new Error("Unexpected write after cancellation: " + sql);
        },
      };
      bilibili.search = async (request) => {
        searchStarted();
        return new Promise((resolve, reject) =>
          request.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(request.signal.reason);
            },
            { once: true },
          ),
        );
      };
      const timer = startResourceJobRunner(pool);
      try {
        await started;
        const expected = action === "pause" ? "paused" : "cancelled";
        assert.equal(
          (
            await (action === "pause"
              ? setResourceJobPaused(pool, "job", true)
              : cancelResourceJob(pool, "job"))
          ).status,
          expected,
        );
        await new Promise((resolve) => setTimeout(resolve, 1200));
        assert.ok(aborted);
        assert.equal(status, expected);
      } finally {
        clearInterval(timer);
        bilibili.search = oldFetch;
      }
    },
  );
test("resume preserves progress and returns the interrupted song", async () => {
  const job = {
    id: "job",
    status: "paused",
    completed: 1,
    track_ids: ["a", "b"],
    added: 7,
    failures: [],
    retry_track_ids: null,
  };
  const pool = {
    query: async (sql) => {
      assert.match(sql, /status='queued'/);
      assert.match(sql, /status='paused'/);
      job.status = "queued";
      return { rows: [job] };
    },
  };
  const resumed = await setResourceJobPaused(pool, "job", false);
  assert.equal(resumed.completed, 1);
  assert.equal(resumed.added, 7);
  assert.equal(nextResourceStep(resumed).trackId, "b");
});
test("cancellation during primary network fetch does not invoke fallback", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    controller.abort();
    options.signal.throwIfAborted();
  };
  try {
    await assert.rejects(
      searchBilibili(
        { keyword: "Song", refresh: true, signal: controller.signal },
        { waitUntil() {} },
      ),
      { name: "AbortError" },
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});
