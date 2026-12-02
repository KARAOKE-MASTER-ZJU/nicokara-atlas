import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { vocalAudioDirectory } from "../../dist/modules/vocal/audio/cache.js";
import { finishVocalItem } from "../../dist/modules/vocal/results.js";
import { vocalJobSchema } from "../../dist/modules/vocal/repository.js";
import "../../../../tests/helpers/test-database-env.mjs";
// Real queue and library transactions, isolated from production by temporary tables.
import assert from "node:assert/strict";
import { createPool } from "../../dist/infra/db/database.js";
import {
  createVocalJob,
  cancelVocalJob,
} from "../../dist/modules/vocal/service.js";
import { runVocalQueue } from "../../dist/modules/vocal/runner.js";
const pool = createPool(),
  client = await pool.connect();
try {
  await client.query(
    vocalJobSchema.replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  await client.query(
    "CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text); CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb,saved_at timestamptz NOT NULL DEFAULT now())",
  );
  await client.query(
    "CREATE TEMP TABLE account_activity(id uuid,actor_id text,actor_name text,actor_kind text,action text,details jsonb)",
  );
  const video = (id, tags = ["vocal-unmarked"]) => ({
    id,
    songVersionId: "v",
    title: "Queue test " + id,
    url: "https://www.bilibili.com/video/BV1fpv6BaEHD/?p=1",
    tagIds: tags,
  });
  const data = {
    tags: [
      { id: "vocal-unmarked", name: "未标注Vocal", scope: "video" },
      { id: "on", name: "On Vocal", scope: "video" },
      { id: "off", name: "Off Vocal", scope: "video" },
      { id: "pending-review", name: "待审核", scope: "video" },
    ],
    tracks: [{ id: "t", title: "Test", aliases: [], tagIds: [] }],
    versions: [{ id: "v", trackId: "t", displayName: "Singer", tagIds: [] }],
    videos: [
      video("a"),
      video("b"),
      video("c"),
      video("manual", ["on"]),
      video("pending", ["vocal-unmarked", "pending-review"]),
    ],
  };
  await client.query("INSERT INTO library_state VALUES('main',$1,'initial')", [
    JSON.stringify(data),
  ]);
  const query = (...args) => client.query(...args),
    temporaryPool = { query, connect: async () => ({ query, release() {} }) };
  const actor = {
    id: "test",
    username: "Temporary verification",
    kind: "user",
  };
  const job = await createVocalJob(
    temporaryPool,
    ["a", "b", "c", "manual", "pending"],
    actor,
  );
  assert.equal(job.total, 4);
  assert.equal((await createVocalJob(temporaryPool, ["a"], actor)).id, job.id);
  await query("UPDATE vocal_jobs SET status='running' WHERE id=$1", [job.id]);
  let stored = (await query("SELECT * FROM vocal_jobs WHERE id=$1", [job.id]))
    .rows[0];
  await finishVocalItem(
    temporaryPool,
    job,
    stored.items[0],
    { mean: 0.002, coverage: 0 },
    10,
  );
  // Duplicate completion cannot increment counters or overwrite the next resource.
  await finishVocalItem(
    temporaryPool,
    job,
    stored.items[0],
    { mean: 0.04, coverage: 1 },
    10,
  );
  await finishVocalItem(
    temporaryPool,
    job,
    stored.items[1],
    { mean: 0.04, coverage: 1 },
    10,
  );
  await finishVocalItem(
    temporaryPool,
    job,
    stored.items[2],
    { mean: 0.006, coverage: 0.2 },
    10,
  );
  stored = (await query("SELECT * FROM vocal_jobs WHERE id=$1", [job.id]))
    .rows[0];
  assert.equal(stored.completed, 3);
  assert.equal(stored.labeled, 2);
  assert.equal(stored.review_count, 1);
  const saved = (await query("SELECT data FROM library_state WHERE id='main'"))
    .rows[0].data;
  assert.deepEqual(saved.videos[0].tagIds, ["off"]);
  assert.deepEqual(saved.videos[1].tagIds, ["on"]);
  assert.deepEqual(saved.videos[2].tagIds, ["vocal-pending-confirmation"]);
  // Background labels share the same throttled history snapshot.
  assert.equal(
    (await query("SELECT count(*)::int AS n FROM library_history")).rows[0].n,
    1,
  );
  await cancelVocalJob(temporaryPool, job.id);
  await finishVocalItem(
    temporaryPool,
    job,
    stored.items[2],
    { mean: 0.04, coverage: 1 },
    10,
  );
  assert.equal(
    (await query("SELECT completed FROM vocal_jobs WHERE id=$1", [job.id]))
      .rows[0].completed,
    3,
  );
  // Read both the persisted cursor and the audio directory after each attempt.
  const work = await realpath(
    await mkdtemp(path.join(tmpdir(), "atlas-vocal-pg-")),
  );
  try {
    const resource = video("restart");
    saved.videos.push(resource);
    await query("UPDATE library_state SET data=$1 WHERE id='main'", [
      JSON.stringify(saved),
    ]);
    const request = await createVocalJob(temporaryPool, [resource.id], actor);
    const directory = vocalAudioDirectory(work, resource.url);
    const status = async () =>
      (await query("SELECT * FROM vocal_jobs WHERE id=$1", [request.id]))
        .rows[0];
    const shutdown = new AbortController();
    const prepare = async () => {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "source.part"), "partial");
      shutdown.abort();
      throw new Error("downloader stopped");
    };
    await runVocalQueue(temporaryPool, {
      workDirectory: work,
      memory: async () => 2000,
      prepare,
      signal: shutdown.signal,
    });
    const interrupted = await status();
    assert.deepEqual(
      [interrupted.status, interrupted.completed, interrupted.current_attempts],
      ["running", 0, 0],
    );
    await assert.rejects(stat(directory), { code: "ENOENT" });
    await runVocalQueue(temporaryPool, {
      workDirectory: work,
      memory: async () => 2000,
      prepare: async () => {
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "source.part"), "partial");
        throw new Error("fixture download failed");
      },
    });
    const finished = await status();
    assert.deepEqual(
      [
        finished.status,
        finished.completed,
        finished.failed,
        finished.results[0].error,
      ],
      ["completed", 1, 1, "fixture download failed"],
    );
    await assert.rejects(stat(directory), { code: "ENOENT" });
  } finally {
    await rm(work, { recursive: true, force: true });
  }

  if (process.env.VOCAL_PIPELINE_TEST === "1") {
    saved.videos.push({
      ...video("pipeline"),
      url: process.env.VOCAL_TEST_URL || video("pipeline").url,
    });
    await query("UPDATE library_state SET data=$1 WHERE id='main'", [
      JSON.stringify(saved),
    ]);
    const pipeline = await createVocalJob(temporaryPool, ["pipeline"], actor);
    await runVocalQueue(temporaryPool);
    const result = (
      await query("SELECT * FROM vocal_jobs WHERE id=$1", [pipeline.id])
    ).rows[0];
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(result.failed, 0, JSON.stringify(result.results));
    assert.equal(result.completed, 1);
    console.log(
      "Isolated download/model/tag pipeline:",
      JSON.stringify({
        elapsedSeconds: result.elapsed_seconds,
        labeled: result.labeled,
        review: result.review_count,
        results: result.results,
      }),
    );
  }
  console.log(
    "PostgreSQL Vocal verification passed: selection, duplicates, automatic tags, review tags, history and cancellation.",
  );
} finally {
  client.release();
  await pool.end();
}
