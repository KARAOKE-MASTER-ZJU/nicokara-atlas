import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createPool } from "../../dist/infra/db/database.js";
import {
  acceptTaskSubmission,
  taskSubmissionSchema,
} from "../../dist/infra/jobs/submission.js";

test("请求重放在资料库事务中复用已受理的任务，失败事务不消费请求 ID", async () => {
  const pool = createPool(),
    client = await pool.connect();
  const scope = {
    connect: async () => ({ query: client.query.bind(client), release() {} }),
  };
  try {
    await client.query(
      taskSubmissionSchema.replace(
        "CREATE TABLE IF NOT EXISTS",
        "CREATE TEMP TABLE",
      ),
    );
    await client.query(
      "CREATE TEMP TABLE test_submitted_jobs(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, status text NOT NULL)",
    );
    const actor = { id: "fixture-member", kind: "user" };
    const key = {
      actor,
      requestId: "fixture_request_A1",
      kind: "manual",
      intent: { trackId: "song", urls: ["url?p=2"] },
    };
    const create = async (db) =>
      (
        await db.query(
          "INSERT INTO test_submitted_jobs(status) VALUES('queued') RETURNING *",
        )
      ).rows[0];
    const find = async (db, id) =>
      (await db.query("SELECT * FROM test_submitted_jobs WHERE id=$1", [id]))
        .rows[0];
    const original = await acceptTaskSubmission(scope, key, create, find);
    assert.equal(original.status, "queued");
    await client.query(
      "UPDATE test_submitted_jobs SET status='completed' WHERE id=$1",
      [original.id],
    );
    assert.deepEqual(await acceptTaskSubmission(scope, key, create, find), {
      id: original.id,
      status: "completed",
    });
    await assert.rejects(
      acceptTaskSubmission(
        scope,
        { ...key, intent: { trackId: "another" } },
        create,
        find,
      ),
      { status: 409 },
    );
    const retry = { ...key, requestId: "fixture_request_A2" };
    await assert.rejects(
      acceptTaskSubmission(
        scope,
        retry,
        async (db) => {
          await create(db);
          throw Error("写入失败");
        },
        find,
      ),
      /写入失败/,
    );
    assert.equal(
      (await client.query("SELECT id FROM test_submitted_jobs")).rowCount,
      1,
    );
    assert.equal(
      (await acceptTaskSubmission(scope, retry, create, find)).status,
      "queued",
    );
  } finally {
    client.release();
    await pool.end();
  }
});
