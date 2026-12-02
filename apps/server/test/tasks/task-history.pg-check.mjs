import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import pg from "pg";
import { deleteFinishedTasks } from "../../dist/domains/tasks/history.js";
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});
try {
  for (const [kind, table] of [
    ["resource", "resource_search_jobs"],
    ["check", "resource_check_jobs"],
    ["vocal", "vocal_jobs"],
  ]) {
    await pool.query(
      `CREATE TEMP TABLE ${table}(id text PRIMARY KEY,status text)`,
    );
    await pool.query(
      `INSERT INTO ${table} SELECT value,value FROM unnest(ARRAY['queued','running','paused','completed','cancelled']) value`,
    );
    assert.deepEqual(
      (
        await deleteFinishedTasks(pool, kind, [
          "queued",
          "running",
          "paused",
          "completed",
          "cancelled",
          "missing",
          "completed",
        ])
      ).deletedIds.sort(),
      ["cancelled", "completed"],
    );
    assert.deepEqual(
      (await pool.query(`SELECT id FROM ${table} ORDER BY id`)).rows.map(
        (row) => row.id,
      ),
      ["paused", "queued", "running"],
    );
    assert.equal(
      (await deleteFinishedTasks(pool, kind, ["completed", "missing"]))
        .deletedIds.length,
      0,
    );
    if (kind === "resource") {
      await pool.query(
        "INSERT INTO resource_search_jobs VALUES('deleted-source','failed')",
      );
      assert.deepEqual(
        (await deleteFinishedTasks(pool, kind, ["deleted-source"])).deletedIds,
        ["deleted-source"],
      );
    }
  }
  console.log(
    "Task deletion checks passed: all queues, active-task protection, duplicate/missing ID retry",
  );
} finally {
  await pool.end();
}
