import "../../../../tests/helpers/test-database-env.mjs";
// Exercise real PostgreSQL statements using session-local temporary tables only.
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import { resourceJobSchema } from "../../dist/modules/resources/queue/repository.js";
import { createResourceJob } from "../../dist/modules/resources/search/submit.js";
import { importJobSchema } from "../../dist/modules/resources/imports/repository.js";
import {
  createImportJob,
  importItem,
} from "../../dist/modules/resources/imports/source.js";
import {
  listImportReviews,
  resolveImportReview,
} from "../../dist/modules/resources/imports/reviews.js";
import { runImportJob } from "../../dist/modules/resources/imports/runner.js";
const pool = createPool();
const client = await pool.connect();
try {
  await client.query(
    resourceJobSchema
      .split("ALTER TABLE")[0]
      .replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  // Never execute the legacy public-index removal in this isolated verification.
  await client.query(
    resourceJobSchema.replace(
      "DROP INDEX IF EXISTS one_active_resource_job;",
      "",
    ),
  );
  await client.query(
    importJobSchema
      .match(
        /CREATE TABLE IF NOT EXISTS resource_import_reviews \([\s\S]*?\);/,
      )[0]
      .replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  await client.query(importJobSchema);
  await client.query(
    "CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text); CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb,saved_at timestamptz NOT NULL DEFAULT now())",
  );
  const data = {
    tags: [],
    tracks: [{ id: "a", title: "Song Alpha", aliases: [], tagIds: [] }],
    versions: [{ id: "v", trackId: "a", displayName: "Singer", tagIds: [] }],
    videos: [],
  };
  await client.query(
    "INSERT INTO library_state VALUES('main',$1,'test-version')",
    [JSON.stringify(data)],
  );
  const query = (...args) => client.query(...args),
    temporaryPool = { query, connect: async () => ({ query, release() {} }) };
  const imported = await createImportJob(temporaryPool, {
    kind: "video",
    input: "https://www.bilibili.com/video/BV1fpv6BaEHD/",
  });
  const search = await createResourceJob(temporaryPool, ["a"]);
  assert.equal(imported.job_type, "import");
  assert.equal(search.job_type, "search");
  await query("UPDATE resource_search_jobs SET status='running' WHERE id=$1", [
    imported.id,
  ]);
  const item = {
    bvid: "BV1fpv6BaEHD",
    title: "【ニコカラ】Song Alpha",
    author: "UP",
    parts: [{ page: 1, part: "预告，正片下P", duration: 120 }],
  };
  await runImportJob(
    temporaryPool,
    { ...imported, status: "running" },
    { read: async () => ({ item }) },
  );
  const job = (
    await query("SELECT * FROM resource_search_jobs WHERE id=$1", [imported.id])
  ).rows[0];
  assert.equal(job.status, "completed");
  assert.equal(job.completed, 1);
  assert.equal(job.pending, 1);
  const reviews = await listImportReviews(temporaryPool);
  assert.equal(reviews.total, 1);
  const resolved = await resolveImportReview(temporaryPool, {
    id: reviews.items[0].id,
    action: "match",
    trackId: "a",
    versionId: "v",
  });
  assert.equal(resolved.added, 1);
  assert.equal(
    (
      await resolveImportReview(temporaryPool, {
        id: reviews.items[0].id,
        action: "match",
        trackId: "a",
      })
    ).added,
    0,
  );
  assert.equal((await listImportReviews(temporaryPool)).total, 0);
  assert.equal(
    (await query("SELECT data FROM library_state WHERE id='main'")).rows[0].data
      .videos.length,
    1,
  );
  const row = (
    await query("SELECT data,version FROM library_state WHERE id='main'")
  ).rows[0];
  row.data.videos = [];
  await query("UPDATE library_state SET data=$1 WHERE id='main'", [row.data]);
  assert.equal(
    (await importItem(temporaryPool, row, item, "reimport")).pending,
    1,
  );
  const reopened = (
    await query("SELECT * FROM resource_import_reviews WHERE id=$1", [
      reviews.items[0].id,
    ])
  ).rows[0];
  assert.equal(reopened.status, "pending");
  assert.equal(reopened.job_id, "reimport");
  assert.equal(reopened.track_id, null);
  assert.equal(
    (await importItem(temporaryPool, row, item, "repeat")).pending,
    0,
  );
  await resolveImportReview(temporaryPool, {
    id: reopened.id,
    action: "ignore",
  });
  assert.equal(
    (await importItem(temporaryPool, row, item, "ignored-repeat")).pending,
    0,
  );
  console.log(
    "PostgreSQL temporary-table verification passed: queue, checkpoint, persistent review, resolution and idempotency.",
  );
} finally {
  client.release();
  await pool.end();
}
