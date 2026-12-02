import "../../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPool } from "../../dist/infra/db/database.js";
import { storeCatalog } from "../../dist/modules/metadata/storage/import-catalog.js";

const pool = createPool();
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path TO pg_temp");
  await client.query(
    await readFile(
      new URL("../../resources/metadata-schema.sql", import.meta.url),
      "utf8",
    ),
  );
  const at = "2026-10-07T00:00:00Z";
  const best = {
    id: "bestdori:music:1",
    source: "bestdori",
    sourceId: "music:1",
    url: "https://bestdori.com/info/songs/1",
    collectedAt: at,
  };
  const moe = {
    id: "moenotes:music:1",
    source: "moenotes",
    sourceId: "music:1",
    url: "https://bdon.moe/music/1",
    collectedAt: at,
  };
  const projectId = "bang-dream";
  const catalog = {
    schemaVersion: 1,
    projects: [
      {
        id: projectId,
        name: "BanG Dream!",
        source: "bestdori",
        sources: ["bestdori", "moenotes"],
      },
    ],
    tracks: [{ id: "song", projectId, source: best, sources: [best, moe] }],
    performers: [
      { id: "band", projectId, source: best },
      { id: "vocalist", projectId, source: moe },
    ],
    versions: [
      {
        id: "version",
        trackId: "song",
        projectId,
        performerIds: ["band"],
        vocalistIds: ["vocalist"],
        sources: [best, moe],
      },
    ],
    reviews: [],
  };
  await storeCatalog(client, catalog);
  await client.query(
    "UPDATE metadata_entities SET manual_data=$1 WHERE id='song'",
    [{ title: "Manual" }],
  );
  catalog.tracks[0].title = "Source revision";
  await storeCatalog(client, catalog);
  const getSong = async () =>
    (
      await client.query(
        "SELECT source_data->>'title' AS title, manual_data->>'title' AS manual FROM metadata_entities WHERE id='song'",
      )
    ).rows;
  assert.deepEqual(await getSong(), [
    { title: "Source revision", manual: "Manual" },
  ]);
  assert.deepEqual(
    (
      await client.query(
        "SELECT id FROM metadata_sources WHERE entity_id='song' ORDER BY id",
      )
    ).rows.map((row) => row.id),
    [best.id, moe.id],
  );
  assert.deepEqual(
    (
      await client.query(
        "SELECT performer_id FROM metadata_version_performers WHERE version_id='version' ORDER BY performer_id",
      )
    ).rows.map((row) => row.performer_id),
    ["band", "vocalist"],
  );
  await client.query("SAVEPOINT source_update");
  catalog.tracks[0].title = "Rejected";
  // A review without a reason is rejected by the database after the source entities have been written.
  catalog.reviews.push({ id: "incomplete-review", reason: null, evidence: {} });
  await assert.rejects(storeCatalog(client, catalog), { code: "23502" });
  await client.query("ROLLBACK TO SAVEPOINT source_update");
  assert.deepEqual(await getSong(), [
    { title: "Source revision", manual: "Manual" },
  ]);
  console.log(
    "PASS: source refresh retains manual metadata, both providers and both credits; rejected updates roll back",
  );
} finally {
  await client.query("ROLLBACK");
  client.release();
  await pool.end();
}
