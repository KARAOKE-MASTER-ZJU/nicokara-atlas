import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createKtvBatch,
  readKtvBatch,
  publicKtvBatch,
  resumeKtvBatch,
} from "../../dist/domains/ktv/batch-service.js";
import {
  runKtvBatchStep,
  KTV_BATCH_CONCURRENCY,
} from "../../dist/domains/ktv/batch-runner.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
const id = "11111111-1111-4111-8111-111111111111",
  uuid = "22222222-2222-4222-8222-222222222222";
const item = {
  roomId: "room",
  uuid,
  requestId: id,
  song: {
    id,
    title: "Song",
    addedBy: "User",
    url: "https://www.bilibili.com/video/BV1GyKm6gE5M/",
  },
};
test("batch validation rejects malformed items before database or upstream work", async () => {
  const pool = {
    connect() {
      throw Error("Unexpected database access");
    },
  };
  for (const input of [
    null,
    { id, items: [] },
    { id: "wrong", items: [item] },
    { id, items: Array(1001).fill(item) },
    { id, items: [item, item] },
    {
      id,
      items: [{ ...item, song: { ...item.song, url: "https://example.com/" } }],
    },
    { id, items: [{ ...item, song: { ...item.song, addedBy: "" } }] },
  ])
    await assert.rejects(createKtvBatch(pool, input), { status: 400 });
  await assert.rejects(readKtvBatch(pool, "invalid"), { status: 400 });
});
test("batch public progress contains outcomes, without upstream inputs", () => {
  const output = publicKtvBatch({
    id,
    status: "running",
    items: [item],
    completed: 0,
    succeeded: 0,
    failed: 0,
    results: [],
  });
  assert.deepEqual(output, {
    id,
    status: "running",
    total: 1,
    completed: 0,
    succeeded: 0,
    failed: 0,
    results: [],
  });
  assert.equal(JSON.stringify(output).includes("addedBy"), false);
});
test("batch API validates IDs and rejects cross-site submission before querying", async () => {
  const api = createTestApp({
    query() {
      throw Error("Unexpected query");
    },
    connect() {
      throw Error("Unexpected connection");
    },
  });
  const send = (origin) =>
    api.inject({
      url: "https://atlas.test/api/ktv/batches",
      method: "POST",
      headers: {
        host: "atlas.test",
        "x-forwarded-proto": "https",
        "Content-Type": "application/json",
        Origin: origin,
      },
      payload: JSON.stringify({ id, items: [] }),
    });
  assert.equal((await send("https://evil.test")).statusCode, 403);
  assert.equal((await send("https://atlas.test")).statusCode, 400);
  assert.equal(
    (await api.inject({ url: "https://atlas.test/api/ktv/batches?id=invalid" }))
      .statusCode,
    400,
  );
});

function queueFixture(count = 7) {
  const row = {
    id,
    status: "queued",
    items: Array.from({ length: count }, (_, index) => ({
      ...item,
      requestId: randomUUID(),
      song: { ...item.song, id: randomUUID(), title: "Song " + index },
    })),
    completed: 0,
    succeeded: 0,
    failed: 0,
    attempts: 0,
    item_attempts: {},
    results: [],
  };
  let locked = false,
    failCheckpoint = false;
  const query = async (sql, args = []) => {
    if (sql.includes("pg_try_advisory_lock")) {
      const acquired = !locked;
      locked = true;
      return { rows: [{ locked: acquired }] };
    }
    if (sql.includes("pg_advisory_unlock")) {
      locked = false;
      return { rows: [] };
    }
    if (sql.startsWith("SELECT * FROM ktv_batches"))
      return {
        rows:
          sql.includes("WHERE id=$1") ||
          ["queued", "running"].includes(row.status)
            ? [structuredClone(row)]
            : [],
      };
    if (sql.startsWith("UPDATE ktv_batches SET completed")) {
      if (failCheckpoint) {
        failCheckpoint = false;
        throw Error("Checkpoint unavailable");
      }
      row.completed += args[1];
      row.succeeded += args[2];
      row.failed += args[3];
      row.results.push(...JSON.parse(args[4]));
      row.attempts = 0;
      row.status = row.completed === row.items.length ? "completed" : "running";
    } else if (sql.includes("status='awaiting_confirmation'")) {
      row.status = "awaiting_confirmation";
      row.resource_error = JSON.parse(args[1]);
    } else if (sql.includes("SET items=$2")) {
      row.items = JSON.parse(args[1]);
      row.resource_error = null;
      row.status = "queued";
    } else if (sql.includes("SET resource_error=NULL")) {
      row.results.push(...JSON.parse(args[1]));
      row.resource_error = null;
      row.completed++;
      row.failed++;
      row.status = row.completed === row.items.length ? "completed" : "queued";
    } else if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql))
      return { rows: [] };
    else if (sql.includes("item_attempts=$2")) {
      row.status = "running";
      row.attempts = 0;
      row.item_attempts = JSON.parse(args[1]);
    } else if (sql.includes("SET status='completed'")) row.status = "completed";
    else throw Error("Unexpected queue query: " + sql);
    return { rows: [] };
  };
  return {
    row,
    pool: { connect: async () => ({ query, release() {} }) },
    isLocked: () => locked,
    failNextCheckpoint: () => {
      failCheckpoint = true;
    },
  };
}
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("batch submits one song at a time, preserving selection order across checkpoints", async () => {
  const fixture = queueFixture(),
    gates = fixture.row.items.map(deferred),
    calls = [];
  let active = 0,
    peak = 0;
  const ktv = {
    add: async (input) => {
      const index = fixture.row.items.findIndex(
        (item) => item.song.id === input.song.id,
      );
      calls.push(index);
      active++;
      peak = Math.max(peak, active);
      await gates[index].promise;
      active--;
      return { success: true };
    },
  };
  const first = runKtvBatchStep(fixture.pool, { ktv });
  await nextTurn();
  assert.deepEqual(calls, [0]);
  assert.equal(peak, 1);
  assert.equal(KTV_BATCH_CONCURRENCY, 1);
  await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(calls.length, 1, "another worker cannot acquire the lock");
  gates.forEach((gate) => gate.resolve());
  await first;
  for (let i = 0; i < 6; i++) await runKtvBatchStep(fixture.pool, { ktv });
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(fixture.row.succeeded, 7);
  assert.equal(fixture.row.status, "completed");
  await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(calls.length, 7);
});

test("uncertain retries finish in place before later songs and retain request IDs", async () => {
  const fixture = queueFixture(),
    calls = [];
  const ktv = {
    add: async (input) => {
      calls.push(structuredClone(input));
      if (input.song.id === fixture.row.items[0].song.id)
        throw Object.assign(Error("Lost response"), { code: "KTV_UNCERTAIN" });
      return { success: true };
    },
  };
  for (let step = 0; step < 9; step++)
    await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(fixture.row.status, "completed");
  assert.equal(fixture.row.succeeded, 6);
  assert.equal(fixture.row.failed, 1);
  assert.deepEqual(
    calls.slice(0, 3).map((item) => item.song.id),
    Array(3).fill(fixture.row.items[0].song.id),
  );
  assert.equal(
    new Set(calls.slice(0, 3).map((item) => item.requestId)).size,
    1,
  );
  assert.equal(fixture.row.item_attempts[6], 1);
});

test("checkpoint failure retries the same entry before moving forward", async () => {
  const fixture = queueFixture(3),
    calls = [];
  fixture.failNextCheckpoint();
  const ktv = {
    add: async (input) => {
      calls.push(input);
      return { success: true };
    },
  };
  await assert.rejects(
    runKtvBatchStep(fixture.pool, { ktv }),
    /Checkpoint unavailable/,
  );
  assert.equal(fixture.isLocked(), false);
  assert.equal(fixture.row.completed, 0);
  for (let i = 0; i < 3; i++) await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(fixture.row.succeeded, 3);
});

test("room replacement stops all later songs, including after restart", async () => {
  const fixture = queueFixture(),
    calls = [];
  const ktv = {
    add: async (input) => {
      calls.push(input);
      throw Object.assign(Error("Room replaced"), { code: "KTV_ROOM_CHANGED" });
    },
  };
  await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(calls.length, 1);
  assert.equal(fixture.row.succeeded, 0);
  assert.equal(fixture.row.failed, 7);
  assert.equal(fixture.row.status, "completed");
  const resumed = queueFixture(4);
  resumed.row.results = [
    { index: 0, success: false, code: "KTV_ROOM_CHANGED" },
  ];
  resumed.row.completed = 1;
  resumed.row.failed = 1;
  await runKtvBatchStep(resumed.pool, {
    ktv: {
      add() {
        throw Error("Must not resume a replaced room");
      },
    },
  });
  assert.equal(resumed.row.failed, 4);
  assert.equal(resumed.row.status, "completed");
});

test("legacy progress and retry counts survive while subsequent songs wait their turn", async () => {
  const fixture = queueFixture(4),
    calls = [];
  fixture.row.completed = 2;
  fixture.row.succeeded = 2;
  fixture.row.results = [0, 1].map((index) => ({
    index,
    success: true,
    songId: fixture.row.items[index].song.id,
  }));
  fixture.row.attempts = 2;
  const ktv = {
    add: async (input) => {
      calls.push(input);
      throw Object.assign(Error("Lost response"), { code: "KTV_UNCERTAIN" });
    },
  };
  await runKtvBatchStep(fixture.pool, { ktv });
  assert.deepEqual(calls, [fixture.row.items[2]]);
  assert.equal(fixture.row.item_attempts[2], 3);
  assert.equal(fixture.row.completed, 3);
  await runKtvBatchStep(fixture.pool, { ktv });
  assert.equal(fixture.row.item_attempts[3], 1);
});

for (const accepted of [true, false])
  test(`resource failure pauses in place; confirmation=${accepted} resumes without overtaking`, async () => {
    const fixture = queueFixture(3),
      calls = [];
    const ktv = {
      add: async (input) => {
        calls.push(structuredClone(input));
        if (!input.skipResourceCheck)
          throw Object.assign(Error("Cannot verify"), {
            code: "KTV_RESOURCE_UNVERIFIED",
          });
        return { success: true };
      },
    };
    await runKtvBatchStep(fixture.pool, { ktv });
    assert.equal(fixture.row.status, "awaiting_confirmation");
    assert.equal(fixture.row.completed, 0);
    assert.equal(publicKtvBatch(fixture.row).resourceError.index, 0);
    await runKtvBatchStep(fixture.pool, { ktv });
    assert.equal(calls.length, 1);
    await resumeKtvBatch(fixture.pool, { id, skipResourceCheck: accepted });
    if (accepted) {
      assert(
        fixture.row.items.every((item) => item.skipResourceCheck === true),
      );
      for (let i = 0; i < 3; i++) await runKtvBatchStep(fixture.pool, { ktv });
      assert.deepEqual(
        calls.map((item) => item.song.id),
        [
          fixture.row.items[0].song.id,
          ...fixture.row.items.map((item) => item.song.id),
        ],
      );
      assert.equal(fixture.row.succeeded, 3);
    } else {
      assert.equal(fixture.row.completed, 1);
      assert.equal(fixture.row.failed, 1);
      await runKtvBatchStep(fixture.pool, { ktv });
      assert.equal(fixture.row.resource_error.index, 1);
    }
  });
