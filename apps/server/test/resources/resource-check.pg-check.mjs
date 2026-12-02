import "../../../../tests/helpers/test-database-env.mjs";
// Session-local temporary tables shadow production tables; no production rows are changed.
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import { resourceCheckSchema } from "../../dist/modules/resources/checks/repository.js";
import {
  createResourceCheck,
  cancelResourceCheck,
} from "../../dist/modules/resources/checks/service.js";
import { finishResourceCheckBatch } from "../../dist/modules/resources/checks/results.js";
import { startResourceCheckRunner } from "../../dist/modules/resources/checks/runner.js";
import { applyResourceInspection } from "../../dist/modules/resources/checks/inspection.js";
const pool = createPool(),
  client = await pool.connect(),
  query = client.query.bind(client),
  temporary = { query, connect: async () => ({ query, release() {} }) };
const url = "https://www.bilibili.com/video/BV1fpv6BaEHD/";
const fixture = {
  tags: [],
  tracks: [{ id: "t", title: "Test", aliases: [], tagIds: [] }],
  versions: [{ id: "v", trackId: "t", displayName: "", tagIds: [] }],
  videos: [
    { id: "a", songVersionId: "v", title: "P1", url, tagIds: [], priority: 5 },
    {
      id: "b",
      songVersionId: "v",
      title: "P2",
      url: url + "?p=2",
      tagIds: [],
      priority: 9,
    },
  ],
};
try {
  await query(
    "CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text);CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb,saved_at timestamptz NOT NULL DEFAULT now());CREATE TEMP TABLE account_activity(id uuid PRIMARY KEY,actor_id text,actor_name text,actor_kind text,action text,details jsonb)",
  );
  await query(
    resourceCheckSchema.replace(
      "CREATE TABLE IF NOT EXISTS",
      "CREATE TEMP TABLE",
    ),
  );
  await query("INSERT INTO library_state VALUES($1,$2,$3)", [
    "main",
    JSON.stringify(fixture),
    "baseline",
  ]);
  const job = await createResourceCheck(temporary, ["a", "b"], {
    id: "test",
    username: "Test",
  });
  assert.equal(job.groups, 1);
  assert.equal(job.total, 2);
  assert.equal((await createResourceCheck(temporary, ["a"], null)).id, job.id);
  let raw = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [job.id])
  ).rows[0];
  await query("UPDATE resource_check_jobs SET status='running' WHERE id=$1", [
    job.id,
  ]);
  await finishResourceCheckBatch(temporary, raw, [
    {
      index: raw.completed,
      key: raw.items[0].key,
      result: {
        available: true,
        pages: [{ page: 1, cid: "22" }],
        weighted: { videoWeight: 88, weightMetadata: { favorites: 123 } },
      },
    },
  ]);
  let library = (await query("SELECT data FROM library_state WHERE id='main'"))
    .rows[0].data;
  assert.equal(library.videos[0].priority, 88);
  assert(library.videos[1].tagIds.includes("resource-unavailable"));
  assert.equal(
    (
      await query("SELECT status FROM resource_check_jobs WHERE id=$1", [
        job.id,
      ])
    ).rows[0].status,
    "completed",
  );
  assert.equal(
    (await query("SELECT count(*)::int AS n FROM account_activity")).rows[0].n,
    2,
  );
  applyResourceInspection(library, raw.items[0], {
    available: false,
    reason: "UP 主设置为仅自己可见",
    reasonCode: "owner_only",
    code: 62012,
  });
  await query("UPDATE library_state SET data=$1 WHERE id='main'", [
    JSON.stringify(library),
  ]);
  const recovery = await createResourceCheck(temporary, ["a", "b"], null);
  assert.equal(recovery.total, 2);
  raw = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [recovery.id])
  ).rows[0];
  // Run the actual worker against temporary tables and an injected successful upstream.
  const timer = startResourceCheckRunner(temporary, {
    tickIntervalMs: 10,
    policy: { run: (fn) => fn() },
    inspect: async () => ({
      available: true,
      pages: [
        { page: 1, cid: "22" },
        { page: 2, cid: "33" },
      ],
      weighted: { videoWeight: 99, weightMetadata: { favorites: 200 } },
    }),
  });
  try {
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 20));
      if (
        (
          await query("SELECT status FROM resource_check_jobs WHERE id=$1", [
            recovery.id,
          ])
        ).rows[0].status === "completed"
      )
        break;
    }
  } finally {
    timer.stop();
  }
  assert.equal(
    (
      await query("SELECT status FROM resource_check_jobs WHERE id=$1", [
        recovery.id,
      ])
    ).rows[0].status,
    "completed",
  );
  library = (await query("SELECT data FROM library_state WHERE id='main'"))
    .rows[0].data;
  assert(
    library.videos.every(
      (v) => v.available && !v.tagIds.includes("resource-unavailable"),
    ),
  );
  assert(
    library.videos.every(
      (v) =>
        v.resourceCheck.reasonCode === undefined &&
        v.resourceCheck.upstreamCode === undefined &&
        v.resourceCheck.unavailableAt === undefined,
    ),
  );
  const libraryHistory = async () =>
    (await query("SELECT version FROM library_history ORDER BY version")).rows;
  const historyBefore = await libraryHistory();
  const cancelled = await createResourceCheck(temporary, ["a"], null);
  raw = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [cancelled.id])
  ).rows[0];
  await cancelResourceCheck(temporary, cancelled.id);
  await finishResourceCheckBatch(temporary, raw, [
    {
      index: raw.completed,
      key: raw.items[0].key,
      result: {
        available: false,
        reason: "Missing",
      },
    },
  ]);
  assert.deepEqual(
    (await query("SELECT data FROM library_state WHERE id='main'")).rows[0]
      .data,
    library,
  );
  const failed = await createResourceCheck(temporary, ["a"], null);
  raw = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [failed.id])
  ).rows[0];
  await query("UPDATE resource_check_jobs SET status='running' WHERE id=$1", [
    failed.id,
  ]);
  await finishResourceCheckBatch(temporary, raw, [
    {
      index: raw.completed,
      key: raw.items[0].key,
      result: { error: "timeout" },
    },
  ]);
  assert.deepEqual(
    (await query("SELECT data FROM library_state WHERE id='main'")).rows[0]
      .data,
    library,
  );
  assert.deepEqual(await libraryHistory(), historyBefore);
  const progress = await query(
    "SELECT id, status, completed, failed FROM resource_check_jobs WHERE id = ANY($1::text[])",
    [[cancelled.id, failed.id]],
  );
  const byId = new Map(progress.rows.map((row) => [row.id, row]));
  assert.deepEqual(byId.get(cancelled.id), {
    id: cancelled.id,
    status: "cancelled",
    completed: 0,
    failed: 0,
  });
  assert.deepEqual(byId.get(failed.id), {
    id: failed.id,
    status: "completed",
    completed: 1,
    failed: 1,
  });
  const bulk = Array.from({ length: 20 }, (_, i) => ({
    id: "bulk-" + i,
    songVersionId: "v",
    title: "bulk " + i,
    url:
      "https://www.bilibili.com/video/BV" + String(i).padStart(10, "0") + "/",
    tagIds: [],
    priority: 1,
  }));
  library.videos.push(...bulk);
  await query("UPDATE library_state SET data=$1 WHERE id='main'", [
    JSON.stringify(library),
  ]);
  const batch = await createResourceCheck(
    temporary,
    bulk.map((v) => v.id),
    { id: "test", username: "Test" },
  );
  await query("UPDATE resource_check_jobs SET status='running' WHERE id=$1", [
    batch.id,
  ]);
  raw = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [batch.id])
  ).rows[0];
  const entries = raw.items.map((item, index) => ({
    index,
    key: item.key,
    result: {
      available: true,
      pages: [{ page: 1, cid: "22" }],
      weighted: { videoWeight: 55, weightMetadata: { favorites: 100 } },
    },
  }));
  await query(`CREATE FUNCTION pg_temp.reject_scan_save() RETURNS trigger LANGUAGE plpgsql AS $check$ BEGIN RAISE EXCEPTION 'injected batch failure'; END $check$;
 CREATE TRIGGER reject_save BEFORE UPDATE ON library_state FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_scan_save()`);
  await assert.rejects(
    finishResourceCheckBatch(temporary, raw, entries),
    /injected batch failure/,
  );
  assert.equal(
    (
      await query("SELECT completed FROM resource_check_jobs WHERE id=$1", [
        batch.id,
      ])
    ).rows[0].completed,
    0,
  );
  assert.deepEqual(
    (await query("SELECT data FROM library_state WHERE id='main'")).rows[0]
      .data,
    library,
  );
  await query("DROP TRIGGER reject_save ON library_state");
  await finishResourceCheckBatch(temporary, raw, entries);
  const finished = (
    await query("SELECT * FROM resource_check_jobs WHERE id=$1", [batch.id])
  ).rows[0];
  assert.equal(finished.completed, 20);
  assert.equal(finished.checked, 20);
  assert.equal(finished.status, "completed");
  assert.equal(
    (
      await query(
        "SELECT count(*)::int n FROM account_activity WHERE action='resource-check.result' AND details->>'jobId'=$1",
        [batch.id],
      )
    ).rows[0].n,
    1,
  );
  const persisted = (
    await query("SELECT data FROM library_state WHERE id='main'")
  ).rows[0].data;
  assert(
    persisted.videos
      .filter((v) => v.id.startsWith("bulk-"))
      .every((v) => v.priority === 55),
  );
  await finishResourceCheckBatch(temporary, raw, entries);
  assert.equal(
    (
      await query("SELECT completed FROM resource_check_jobs WHERE id=$1", [
        batch.id,
      ])
    ).rows[0].completed,
    20,
  );
  console.log(
    "PostgreSQL temporary tables: submission, grouping, deduplication, runner, score refresh, unavailable label, recovery, audit, cancellation and failure isolation passed",
  );
} finally {
  client.release();
  await pool.end();
}
