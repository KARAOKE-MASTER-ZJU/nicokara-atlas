import "../../../../tests/helpers/test-database-env.mjs";
// All test data lives in session-local PostgreSQL temporary tables.
import assert from "node:assert/strict";
import { diff } from "@atlas/shared/rules/library-changes";
import { randomUUID } from "node:crypto";
import { createPool } from "../../dist/infra/db/database.js";
import { tokenHash } from "../../dist/domains/accounts/credentials.js";
import { auditSchema } from "../../dist/domains/accounts/repository.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { saveLibrary } from "../../dist/modules/library/write.js";
import { resourceJobSchema } from "../../dist/modules/resources/queue/repository.js";
import { createResourceJob } from "../../dist/modules/resources/search/submit.js";
import { latestResourceJob } from "../../dist/modules/resources/queue/control.js";
import { importJobSchema } from "../../dist/modules/resources/imports/repository.js";
import { createImportJob } from "../../dist/modules/resources/imports/source.js";
import { resolveImportReview } from "../../dist/modules/resources/imports/reviews.js";
const pool = createPool(),
  client = await pool.connect(),
  query = client.query.bind(client),
  temporary = { query, connect: async () => ({ query, release() {} }) };
try {
  await query(
    "CREATE TEMP TABLE library_state(id text PRIMARY KEY,data jsonb,version text);CREATE TEMP TABLE library_history(version text PRIMARY KEY,data jsonb,saved_at timestamptz DEFAULT now());CREATE TEMP TABLE profiles(id uuid PRIMARY KEY,username text,must_change_password boolean);CREATE TEMP TABLE user_sessions(token_hash text PRIMARY KEY,profile_id uuid,expires_at timestamptz)",
  );
  await query(
    resourceJobSchema
      .split("ALTER TABLE")[0]
      .replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  await query(
    resourceJobSchema.replace(
      "DROP INDEX IF EXISTS one_active_resource_job;",
      "",
    ),
  );
  await query(
    importJobSchema
      .match(
        /CREATE TABLE IF NOT EXISTS resource_import_reviews \([\s\S]*?\);/,
      )[0]
      .replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  await query(importJobSchema);
  await query(
    auditSchema.replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE"),
  );
  const alice = {
      id: randomUUID(),
      username: "Audit Test Alice",
      kind: "user",
    },
    bob = { id: randomUUID(), username: "Audit Test Bob", kind: "user" };
  for (const [actor, token] of [
    [alice, "alice-token"],
    [bob, "bob-token"],
  ]) {
    await query("INSERT INTO profiles VALUES($1,$2,false)", [
      actor.id,
      actor.username,
    ]);
    await query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(token), actor.id],
    );
  }
  const initial = await saveLibrary(
    temporary,
    {
      tags: [],
      tracks: [
        { id: "t", title: "Before", aliases: [], tagIds: [] },
        { id: "t2", title: "Second", aliases: [], tagIds: [] },
      ],
      versions: [{ id: "v", trackId: "t", displayName: "Singer", tagIds: [] }],
      videos: [],
    },
    null,
  );
  const api = createTestApp(temporary, { allowPublicEdit: true });
  const request = (token, changes) =>
    api.inject({
      url: "https://test.local/api/library",
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Cookie: "__Host-atlas_session=" + token } : {}),
      },
      payload: JSON.stringify({ changes, actor: bob }),
    });
  const next = structuredClone(initial.data);
  next.tracks[0].title = "After";
  const changes = diff(initial.data, next);
  assert.equal((await request("", changes)).statusCode, 401);
  assert.equal((await request("alice-token", changes)).statusCode, 200);
  const audit = (
    await query("SELECT * FROM account_activity WHERE action='library.edit'")
  ).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, alice.id);
  assert.equal(audit[0].actor_name, alice.username);
  await createResourceJob(temporary, ["t"], alice);
  await createResourceJob(temporary, ["t", "t2"], bob);
  const job = (await query("SELECT * FROM resource_search_jobs")).rows[0];
  assert.equal(job.track_actors.t.id, alice.id);
  assert.equal(job.track_actors.t2.id, bob.id);
  assert.equal("actor" in (await latestResourceJob(temporary)), false);
  const importing = await createImportJob(
    temporary,
    { kind: "video", input: "https://www.bilibili.com/video/BV1fpv6BaEHD/" },
    bob,
  );
  assert.equal(
    (
      await query("SELECT actor FROM resource_search_jobs WHERE id=$1", [
        importing.id,
      ])
    ).rows[0].actor.id,
    bob.id,
  );
  const review = {
    item: {
      bvid: "BV1fpv6BaEHD",
      title: "After",
      author: "Test",
      sourceTags: [],
    },
    part: { page: 1, part: "After", duration: 120 },
  };
  await query(
    "INSERT INTO resource_import_reviews(id,job_id,payload) VALUES($1,$2,$3)",
    ["review-test", importing.id, JSON.stringify(review)],
  );
  await resolveImportReview(
    temporary,
    { id: "review-test", action: "match", trackId: "t", versionId: "v" },
    bob,
  );
  assert.equal(
    (
      await query(
        "SELECT actor_id FROM account_activity WHERE action='import.write'",
      )
    ).rows[0].actor_id,
    bob.id,
  );
  const before = (
    await query("SELECT data,version FROM library_state WHERE id='main'")
  ).rows[0];
  const edited = structuredClone(before.data);
  edited.tracks[0].title = "Must Roll Back";
  await query(
    "ALTER TABLE account_activity ADD CONSTRAINT reject_test_edits CHECK(action<>'library.edit') NOT VALID",
  );
  assert.equal(
    (await request("alice-token", diff(before.data, edited))).statusCode,
    500,
  );
  const after = (
    await query("SELECT data,version FROM library_state WHERE id='main'")
  ).rows[0];
  assert.equal(after.version, before.version);
  assert.equal(after.data.tracks[0].title, before.data.tracks[0].title);
  console.log(
    "Temporary PostgreSQL tables: anonymous denial, cookie account attribution, merged queue ownership, import attribution and audit failure rollback verified.",
  );
} finally {
  client.release();
  await pool.end();
}
