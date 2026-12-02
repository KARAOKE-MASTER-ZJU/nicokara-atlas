import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import { persistReconciliation } from "../../dist/modules/metadata/reconcile/references.js";

const pool = createPool();
const client = await pool.connect();
try {
  await client.query(`CREATE TEMP TABLE user_favorites (
    profile_id text, item_id text, created_at date, PRIMARY KEY(profile_id,item_id)
  );
  CREATE TEMP TABLE metadata_entities (id text PRIMARY KEY, library_entity_id text);
  INSERT INTO user_favorites VALUES
    ('alice','absorbed','2024-01-01'), ('alice','kept','2024-03-01'), ('bob','absorbed','2024-02-01');
  INSERT INTO metadata_entities VALUES ('from-ll','absorbed'), ('from-fuji',NULL), ('retired','deleted');`);
  const favorites = async () =>
    (
      await client.query(
        "SELECT profile_id, item_id, created_at::text FROM user_favorites ORDER BY profile_id, item_id",
      )
    ).rows;
  const sources = async () =>
    (
      await client.query(
        "SELECT id, library_entity_id FROM metadata_entities ORDER BY id",
      )
    ).rows;
  const before = { favorites: await favorites(), sources: await sources() };
  await client.query("BEGIN");
  await persistReconciliation(
    client,
    {
      removedTracks: ["deleted"],
      removedVersions: [],
      mergedTracks: ["absorbed"],
      mergedVersions: [],
      itemRemaps: [{ from: "absorbed", to: "kept" }],
    },
    [{ sourceId: "from-fuji", libraryId: "kept" }],
  );
  assert.deepEqual(await favorites(), [
    { profile_id: "alice", item_id: "kept", created_at: "2024-03-01" },
    { profile_id: "bob", item_id: "kept", created_at: "2024-02-01" },
  ]);
  assert.deepEqual(await sources(), [
    { id: "from-fuji", library_entity_id: "kept" },
    { id: "from-ll", library_entity_id: "kept" },
    { id: "retired", library_entity_id: null },
  ]);
  await client.query("ROLLBACK");
  assert.deepEqual(
    { favorites: await favorites(), sources: await sources() },
    before,
  );
  console.log(
    "PASS: canonical favorites and source references follow the caller's transaction",
  );
} finally {
  client.release();
  await pool.end();
}
