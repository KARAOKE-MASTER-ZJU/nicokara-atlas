import test from "node:test";
import assert from "node:assert/strict";
import { createScheduleDispatcher } from "../../dist/domains/schedules/dispatcher.js";
test("pending source lookup does not block schedule dispatch and only one lookup runs at once", async () => {
  let release,
    calls = 0;
  const gate = new Promise((resolve) => (release = resolve));
  const dispatcher = createScheduleDispatcher(
    { query: async () => ({ rows: [] }) },
    {
      refreshPendingInfo: async () => {
        calls++;
        await gate;
        return true;
      },
    },
  );
  assert.equal(await dispatcher.tick(), false);
  assert.equal(calls, 1);
  assert.equal(await dispatcher.tick(), false);
  assert.equal(calls, 1);
  release();
  await dispatcher.drain();
});
test("metadata serializes in its own lane while subscriptions and scans are dispatched", async () => {
  const tasks = [
    ["m1", "metadata"],
    ["m2", "metadata"],
    ["sub", "subscription"],
    ["scan", "scan"],
  ].map(([id, kind]) => ({
    id,
    kind,
    config: { cadence: "daily", time: "05:00" },
    last_status: null,
    requested: true,
  }));
  const pool = {
    query: async (sql, values = []) => {
      if (sql.includes("last_status='submitted'")) return { rows: [] };
      if (sql.startsWith("SELECT *"))
        return {
          rows: tasks
            .filter(
              (task) =>
                task.requested &&
                task.last_status !== "running" &&
                (!sql.includes("kind<>'metadata'") || task.kind !== "metadata"),
            )
            .slice(0, 1),
        };
      if (sql.includes("SET requested=false,last_status='running'")) {
        const task = tasks.find((task) => task.id === values[0]);
        task.last_status = "running";
        task.requested = false;
        return { rows: [structuredClone(task)] };
      }
      if (sql.startsWith("UPDATE scheduled_tasks SET last_status=$2")) {
        tasks.find((task) => task.id === values[0]).last_status = values[1];
        return { rows: [] };
      }
      throw Error(sql);
    },
  };
  let release,
    active = 0,
    maxActive = 0;
  const gate = new Promise((resolve) => (release = resolve)),
    calls = [];
  const dispatcher = createScheduleDispatcher(pool, {
    refreshPendingInfo: async () => false,
    runTask: async (_pool, task) => {
      calls.push(task.id);
      if (task.kind === "metadata") {
        active++;
        maxActive = Math.max(maxActive, active);
        await gate;
        active--;
      }
      return { status: "completed" };
    },
  });
  assert.equal(await dispatcher.tick(), true);
  assert.deepEqual(calls, ["m1"]);
  assert.equal(await dispatcher.tick(), true);
  assert.equal(await dispatcher.tick(), true);
  assert.deepEqual(calls, ["m1", "sub", "scan"]);
  assert.equal(await dispatcher.tick(), false);
  release();
  await dispatcher.drain();
  assert.equal(await dispatcher.tick(), true);
  await dispatcher.drain();
  assert.deepEqual(calls, ["m1", "sub", "scan", "m2"]);
  assert.equal(maxActive, 1);
  assert(tasks.every((task) => task.last_status === "completed"));
});
