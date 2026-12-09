import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";
import {
  hashPassword,
  tokenHash,
} from "../../dist/modules/accounts/credentials.js";
import {
  registerUser,
  loginUser,
} from "../../dist/modules/accounts/service.js";
import { setFavoritesBatch } from "../../dist/modules/favorites/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

test("registration and batch favorites preserve existing accounts and sessions", async (t) => {
  const db = await openTestDatabase();
  const api = createTestApp(db, { allowedOrigins: ["http://127.0.0.1:8787"] });
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const id = randomUUID(),
    passwordHash = await hashPassword("123456");
  await db.query(
    "INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES($1,$2,$3,false)",
    [id, "Existing User", passwordHash],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 day')",
    [tokenHash("existing-session"), id],
  );
  await db.query("INSERT INTO user_favorites VALUES($1,$2)", [
    id,
    "existing-favorite",
  ]);
  const before = (await db.query("SELECT * FROM profiles ORDER BY id")).rows;
  await assert.rejects(
    registerUser(db, "Missing Password"),
    (e) => e.status === 400,
  );
  await assert.rejects(
    registerUser(db, "existing user", "replacement"),
    (e) => e.status === 409,
  );
  const oldLogin = await loginUser(db, "Existing User", "123456");
  assert.equal(oldLogin.username, "Existing User");
  assert.deepEqual(
    (await db.query("SELECT * FROM profiles ORDER BY id")).rows,
    before,
  );
  const created = await registerUser(db, "New Review User", "chosen-password");
  await loginUser(db, "New Review User", "chosen-password");
  await assert.rejects(
    loginUser(db, "New Review User", "123456"),
    (e) => e.status === 401,
  );
  const newId = (
    await db.query("SELECT id FROM profiles WHERE username=$1", [
      created.username,
    ])
  ).rows[0].id;
  const ids = Array.from({ length: 500 }, (_, i) => "track-" + i);
  await setFavoritesBatch(db, newId, ids, true);
  await setFavoritesBatch(db, newId, ids, true);
  assert.equal(
    Number(
      (
        await db.query(
          "SELECT count(*) FROM user_favorites WHERE profile_id=$1",
          [newId],
        )
      ).rows[0].count,
    ),
    500,
  );
  const res = await api.inject({
    url: "https://test.local/api/favorites/batch",
    method: "POST",
    headers: {
      Cookie: "__Host-atlas_session=" + created.access_token,
      "Content-Type": "application/json",
    },
    payload: JSON.stringify({
      itemIds: ids,
      enabled: false,
      username: "Existing User",
      profile_id: id,
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(
    Number(
      (
        await db.query(
          "SELECT count(*) FROM user_favorites WHERE profile_id=$1",
          [newId],
        )
      ).rows[0].count,
    ),
    0,
  );
  assert.equal(
    (
      await db.query("SELECT item_id FROM user_favorites WHERE profile_id=$1", [
        id,
      ])
    ).rows[0].item_id,
    "existing-favorite",
  );
  assert.equal(
    (await db.query("SELECT password_hash FROM profiles WHERE id=$1", [id]))
      .rows[0].password_hash,
    passwordHash,
  );
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM user_sessions WHERE token_hash=$1",
        [tokenHash("existing-session")],
      )
    ).rows[0].n,
    1,
  );
});
