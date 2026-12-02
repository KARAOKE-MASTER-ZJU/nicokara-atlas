import "../../../../tests/helpers/test-database-env.mjs";
// All writes use session temporary tables, never production queues or real rooms.
import { ktvBatchSchema } from "../../dist/modules/ktv/repository.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPool } from "../../dist/infra/db/database.js";
import { createKtvClient } from "../../dist/modules/ktv/client.js";
import {
  createKtvBatch,
  readKtvBatch,
  resumeKtvBatch,
} from "../../dist/modules/ktv/batch-service.js";
import { runKtvBatchStep } from "../../dist/modules/ktv/batch-runner.js";
const pool = createPool(),
  client = await pool.connect();
try {
  await client.query(
    ktvBatchSchema.replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  const query = (...args) => client.query(...args);
  const temporary = { query, connect: async () => ({ query, release() {} }) };
  const uuid = randomUUID(),
    items = Array.from({ length: 3 }, (_, index) => ({
      roomId: "test",
      uuid,
      requestId: randomUUID(),
      song: {
        id: randomUUID(),
        title: "Song " + index,
        addedBy: "Test",
        url: "https://www.bilibili.com/video/BV1GyKm6gE5M/?p=" + (index + 1),
      },
    }));
  const input = { id: randomUUID(), items },
    requests = [];
  let uncertain = 0;
  const ktv = {
    ...createKtvClient(() => {
      throw Error("No real upstream");
    }),
    add: async (item) => {
      requests.push(item);
      if (item.song.id === items[1].song.id && uncertain++ < 2)
        throw Object.assign(Error("Uncertain"), { code: "KTV_UNCERTAIN" });
      if (item.song.id === items[2].song.id)
        throw Object.assign(Error("Invalid"), { code: "KTV_RESOURCE_INVALID" });
      return { success: true, song: item.song };
    },
  };
  await createKtvBatch(temporary, input, ktv);
  assert.equal(
    (await createKtvBatch(temporary, JSON.parse(JSON.stringify(input)), ktv))
      .id,
    input.id,
  );
  await assert.rejects(
    createKtvBatch(
      temporary,
      {
        ...input,
        items: [
          { ...items[0], song: { ...items[0].song, title: "Different" } },
        ],
      },
      ktv,
    ),
    { status: 409 },
  );
  // Each step can run in a new worker instance, independently of browser lifetime.
  for (let step = 0; step < 5; step++)
    await runKtvBatchStep(temporary, { ktv });
  const paused = await readKtvBatch(temporary, input.id);
  assert.equal(paused.status, "awaiting_confirmation");
  assert.equal(paused.resourceError.index, 2);
  await resumeKtvBatch(temporary, { id: input.id, skipResourceCheck: false });
  const job = await readKtvBatch(temporary, input.id);
  assert.equal(job.status, "completed");
  assert.equal(job.completed, 3);
  assert.equal(job.succeeded, 2);
  assert.equal(job.failed, 1);
  assert.deepEqual(
    requests.map((r) => r.song.id),
    [
      items[0].song.id,
      items[1].song.id,
      items[1].song.id,
      items[1].song.id,
      items[2].song.id,
    ],
  );
  assert.equal(
    new Set(
      requests
        .filter((r) => r.song.id === items[1].song.id)
        .map((r) => r.requestId),
    ).size,
    1,
  );
  await runKtvBatchStep(temporary, { ktv });
  assert.equal(requests.length, 5);
  const replay = {
    id: randomUUID(),
    items: [
      {
        ...items[0],
        requestId: randomUUID(),
        song: { ...items[0].song, id: randomUUID() },
      },
    ],
  };
  await createKtvBatch(temporary, replay, ktv);
  let crash = true;
  const crashPool = {
    connect: async () => ({
      query: async (sql, ...args) => {
        if (crash && sql.startsWith("UPDATE ktv_batches SET completed")) {
          crash = false;
          throw Error("Simulated interruption after upstream accepted");
        }
        return query(sql, ...args);
      },
      release() {},
    }),
  };
  await assert.rejects(
    runKtvBatchStep(crashPool, { ktv }),
    /Simulated interruption/,
  );
  await runKtvBatchStep(temporary, { ktv });
  assert.equal(requests.at(-1).song.id, requests.at(-2).song.id);
  assert.equal(requests.at(-1).requestId, requests.at(-2).requestId);
  assert.equal((await readKtvBatch(temporary, replay.id)).succeeded, 1);
  const changed = { id: randomUUID(), items };
  await createKtvBatch(temporary, changed, ktv);
  let calls = 0;
  await runKtvBatchStep(temporary, {
    ktv: {
      add: async () => {
        calls++;
        throw Object.assign(Error("Changed"), { code: "KTV_ROOM_CHANGED" });
      },
    },
  });
  const stopped = await readKtvBatch(temporary, changed.id);
  assert.equal(stopped.failed, 3);
  assert.equal(stopped.status, "completed");
  assert.equal(calls, 1);
  console.log(
    "KTV durable queue verified: idempotency, sequential execution, independent retries, resource confirmation, restart replay, room changes and checkpoints.",
  );
} finally {
  client.release();
  await pool.end();
}
