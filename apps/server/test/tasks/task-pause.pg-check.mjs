import { vocalJobSchema } from "../../dist/modules/vocal/repository.js";
import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import {
  setVocalJobPaused,
  cancelVocalJob,
} from "../../dist/modules/vocal/service.js";
import { resourceCheckSchema } from "../../dist/modules/resources/checks/repository.js";
import {
  setResourceCheckPaused,
  cancelResourceCheck,
} from "../../dist/modules/resources/checks/service.js";
const pool = createPool(),
  client = await pool.connect(),
  temporary = { query: client.query.bind(client) };
try {
  for (const [schema, table, pause, cancel, items] of [
    [
      vocalJobSchema,
      "vocal_jobs",
      setVocalJobPaused,
      cancelVocalJob,
      [{ videoId: "test" }],
    ],
    [
      resourceCheckSchema,
      "resource_check_jobs",
      setResourceCheckPaused,
      cancelResourceCheck,
      [{ resources: [{ videoId: "test" }] }],
    ],
  ]) {
    await client.query(
      schema.replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
    );
    await client.query(
      `INSERT INTO ${table}(id,items,status) VALUES('test',$1,'running')`,
      [JSON.stringify(items)],
    );
    assert.equal((await pause(temporary, "test", true)).status, "paused");
    assert.equal(
      (await client.query(`SELECT completed FROM ${table} WHERE id='test'`))
        .rows[0].completed,
      0,
    );
    assert.equal((await pause(temporary, "test", false)).status, "queued");
    await pause(temporary, "test", true);
    assert.equal((await cancel(temporary, "test")).status, "cancelled");
    await assert.rejects(pause(temporary, "test", false), { status: 409 });
  }
  console.log(
    "Pause/resume preserves checkpoints; paused cancellation and terminal guards passed in temporary tables.",
  );
} finally {
  client.release();
  await pool.end();
}
