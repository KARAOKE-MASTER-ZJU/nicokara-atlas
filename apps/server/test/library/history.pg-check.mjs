import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import pg from "pg";
import { transaction } from "../../dist/infra/db/database.js";
import {
  requireLockedLibrary,
  replaceLockedLibrary,
} from "../../dist/modules/library/repository.js";
import {
  pruneHistory,
  historyPolicy,
} from "../../dist/modules/library/history.js";

// Temporary tables on one dedicated connection never touch production history.
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});
try {
  await pool.query(
    "CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb NOT NULL,saved_at timestamptz NOT NULL DEFAULT now())",
  );
  await pool.query(
    "CREATE TEMP TABLE library_state(id text PRIMARY KEY, data jsonb NOT NULL, version text NOT NULL)",
  );
  await pool.query("INSERT INTO library_state VALUES ('main', $1, 'first')", [
    { value: 1 },
  ]);
  function write(value, options) {
    return transaction(pool, async (client) => {
      const current = await requireLockedLibrary(client);
      return replaceLockedLibrary(client, current, { value }, options);
    });
  }
  await write(2);
  const third = await write(3);
  const fourth = await write(4, { background: false });
  assert.deepEqual(
    (
      await pool.query(
        "SELECT version, data FROM library_history ORDER BY data->>'value'",
      )
    ).rows,
    [
      { version: "first", data: { value: 1 } },
      { version: third, data: { value: 3 } },
    ],
  );
  await pool.query(
    "UPDATE library_history SET saved_at=now()-interval '11 minutes'",
  );
  const fifth = await write(5);
  assert.equal(
    (
      await pool.query("SELECT data FROM library_history WHERE version=$1", [
        fourth,
      ])
    ).rows[0].data.value,
    4,
  );
  await assert.rejects(
    transaction(pool, async (client) => {
      const current = await requireLockedLibrary(client);
      await replaceLockedLibrary(
        client,
        current,
        { value: 6 },
        { background: false },
      );
      throw new Error("abort write");
    }),
    /abort write/,
  );
  assert.deepEqual(
    (await pool.query("SELECT version,data FROM library_state")).rows,
    [{ version: fifth, data: { value: 5 } }],
  );
  assert.equal(
    (
      await pool.query("SELECT 1 FROM library_history WHERE version=$1", [
        fifth,
      ])
    ).rowCount,
    0,
  );
  await pool.query("TRUNCATE library_history");
  await pool.query(
    "INSERT INTO library_history SELECT i::text,jsonb_build_object('value',i),now()-(i*interval '1 second') FROM generate_series(1,1000) i",
  );
  assert.equal(await pruneHistory(pool), 900);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS count FROM library_history"))
      .rows[0].count,
    100,
  );
  historyPolicy.maxBytes = 1;
  assert.equal(await pruneHistory(pool), 99);
  assert.equal(
    (await pool.query("SELECT version FROM library_history")).rows[0].version,
    "1",
  );
  assert.equal(await pruneHistory(pool), 0);
  console.log(
    "History checks passed: shared throttle, manual snapshots, rollback, count/byte retention, newest preservation",
  );
} finally {
  await pool.end();
}
