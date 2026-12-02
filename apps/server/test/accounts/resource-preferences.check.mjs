import test from "node:test";
import assert from "node:assert/strict";
import {
  listResourcePreferences,
  setResourcePreference,
} from "../../dist/modules/favorites/preferences.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

test("resource preferences are scoped to the authenticated account, with safe parameterized membership checks", async () => {
  const calls = [];
  const pool = {
    async query(sql, args) {
      calls.push({ sql, args });
      return {
        rows: sql.startsWith("SELECT")
          ? [{ track_id: "song", video_id: "video" }]
          : [{ video_id: "video" }],
      };
    },
  };
  assert.deepEqual(await listResourcePreferences(pool, "owner"), {
    song: "video",
  });
  assert.deepEqual(calls[0].args, ["owner"]);
  await setResourcePreference(pool, "owner", {
    trackId: "song",
    videoId: "video",
    userId: "attacker",
  });
  assert.deepEqual(calls[1].args, ["owner", "song", "video"]);
  assert.match(calls[1].sql, /version\.value->>'trackId'=\$2/);
  await setResourcePreference(pool, "owner", {
    trackId: "song",
    videoId: null,
  });
  assert.match(calls[2].sql, /DELETE/);
  assert.deepEqual(calls[2].args, ["owner", "song"]);
});
test("preferences reject invalid input and moved or missing resources", async () => {
  let writes = 0;
  const pool = {
    async query() {
      writes++;
      return { rows: [] };
    },
  };
  for (const input of [
    null,
    {},
    { trackId: "s", videoId: 123 },
    { trackId: "x".repeat(257), videoId: null },
  ])
    await assert.rejects(
      setResourcePreference(pool, "owner", input),
      (error) => error.status === 400,
    );
  assert.equal(writes, 0);
  await assert.rejects(
    setResourcePreference(pool, "owner", { trackId: "s", videoId: "moved" }),
    (error) => error.status === 409,
  );
});
test("preferences endpoint requires authentication and rejects cross-site writes", async () => {
  const api = createTestApp({ query: async () => ({ rows: [] }) });
  assert.equal(
    (await api.inject({ url: "https://atlas.test/api/resource-preferences" }))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await api.inject({
        url: "https://atlas.test/api/resource-preferences",
        method: "POST",
        headers: {
          host: "atlas.test",
          "x-forwarded-proto": "https",
          Origin: "https://other.test",
          "Content-Type": "application/json",
        },
        payload: "{}",
      })
    ).statusCode,
    403,
  );
});
test("API derives preference owner from the session rather than the submitted account", async () => {
  const calls = [];
  const pool = {
    async query(sql, args) {
      calls.push({ sql, args });
      return {
        rows: sql.includes("FROM user_sessions")
          ? [{ id: "session-owner", username: "Alice" }]
          : [{ video_id: "video" }],
      };
    },
  };
  const response = await createTestApp(pool).inject({
    url: "https://atlas.test/api/resource-preferences",
    method: "POST",
    headers: {
      Authorization: "Bearer session-token",
      "Content-Type": "application/json",
    },
    payload: JSON.stringify({
      userId: "other-owner",
      trackId: "song",
      videoId: "video",
    }),
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls.at(-1).args, ["session-owner", "song", "video"]);
});
