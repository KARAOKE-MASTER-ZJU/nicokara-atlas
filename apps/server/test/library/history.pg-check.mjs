import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import pg from "pg";
import {
  saveHistorySnapshot,
  pruneHistory,
  historyPolicy,
} from "../../dist/domains/library/history.js";

// Temporary tables on one dedicated connection never touch production history.
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});
try {
  await pool.query(
    "CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb NOT NULL,saved_at timestamptz NOT NULL DEFAULT now())",
  );
  const client = await pool.connect();
  try {
    assert.equal(
      await saveHistorySnapshot(
        client,
        "first",
        { value: 1 },
        { background: true },
      ),
      true,
    );
    assert.equal(
      await saveHistorySnapshot(
        client,
        "second",
        { value: 2 },
        { background: true },
      ),
      false,
    );
    assert.equal(
      await saveHistorySnapshot(client, "manual", { value: 3 }),
      true,
    );
    await client.query(
      "UPDATE library_history SET saved_at=now()-interval '11 minutes'",
    );
    assert.equal(
      await saveHistorySnapshot(
        client,
        "third",
        { value: 4 },
        { background: true },
      ),
      true,
    );
    await client.query("BEGIN");
    await saveHistorySnapshot(client, "rolled-back", { value: 5 });
    await client.query("ROLLBACK");
    assert.equal(
      (
        await client.query(
          "SELECT 1 FROM library_history WHERE version='rolled-back'",
        )
      ).rowCount,
      0,
    );
  } finally {
    client.release();
  }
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
