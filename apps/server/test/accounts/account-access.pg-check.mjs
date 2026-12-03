import "../../../../tests/helpers/test-database-env.mjs";
// All test data lives in session-local PostgreSQL temporary tables.
import assert from "node:assert/strict";
import { diff } from "@atlas/shared/rules/library-changes";
import { randomUUID } from "node:crypto";
import { createPool } from "../../dist/infra/db/database.js";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { temporarySchema } from "../../../../tests/helpers/schema.mjs";
import { saveLibrary } from "../../dist/modules/library/write.js";
const pool = createPool(),
  client = await pool.connect(),
  query = client.query.bind(client),
  temporary = { query, connect: async () => ({ query, release() {} }) };
try {
  await query(
    await temporarySchema(
      "library_state",
      "library_history",
      "profiles",
      "user_sessions",
      "account_activity",
    ),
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
    await query(
      "INSERT INTO profiles(id,username,must_change_password) VALUES($1,$2,false)",
      [actor.id, actor.username],
    );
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
    "Temporary PostgreSQL tables: anonymous denial, cookie account attribution and audit failure rollback verified.",
  );
} finally {
  client.release();
  await pool.end();
}
