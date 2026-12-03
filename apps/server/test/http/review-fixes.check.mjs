import test from "node:test";
import assert from "node:assert/strict";
import { apiRequest } from "../../../web/src/services/api/http.ts";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  registerUser,
  loginUser,
} from "../../dist/modules/accounts/service.js";
import {
  verifyPassword,
  hashPassword,
} from "../../dist/modules/accounts/credentials.js";
import { setFavoritesBatch } from "../../dist/modules/favorites/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  readRequestBody,
  requestLimits,
} from "@atlas/shared/node/request-body";

test("registration requires an explicit password and never modifies existing profiles", async () => {
  const queries = [];
  let savedHash;
  const pool = {
    query: async (sql, args) => {
      queries.push(sql);
      if (sql.startsWith("INSERT INTO profiles")) {
        savedHash = args[2];
        return { rows: [{ id: "new", username: "new" }] };
      }
      return { rows: [] };
    },
  };
  for (const password of [undefined, "", "x".repeat(129)])
    await assert.rejects(
      registerUser(pool, "new", password),
      (error) => error.status === 400,
    );
  assert.equal(queries.length, 0);
  await registerUser(pool, "new", "custom-pass");
  assert.equal(await verifyPassword("custom-pass", savedHash), true);
  assert.equal(await verifyPassword("123456", savedHash), false);
  assert.ok(
    queries.every(
      (sql) => !/^DELETE FROM profiles|^UPDATE profiles|^TRUNCATE/.test(sql),
    ),
  );
  await assert.rejects(
    registerUser(
      { query: async () => ({ rows: [] }) },
      "existing",
      "custom-pass",
    ),
    (error) => error.status === 409,
  );
});

test("existing accounts keep their old passwords and can still log in", async () => {
  const profile = {
    id: "existing-id",
    username: "Existing",
    password_hash: await hashPassword("123456"),
    must_change_password: false,
  };
  const before = structuredClone(profile),
    queries = [];
  const pool = {
    query: async (sql) => {
      queries.push(sql);
      return { rows: sql.startsWith("SELECT id,username") ? [profile] : [] };
    },
  };
  assert.equal(
    (await loginUser(pool, "Existing", "123456")).username,
    "Existing",
  );
  assert.deepEqual(profile, before);
  assert.ok(
    queries.every((sql) => !/^UPDATE profiles|^DELETE FROM profiles/.test(sql)),
  );
});

test("batch favorites validate, deduplicate and update memberships in one transaction per chunk", async () => {
  const calls = [],
    query = async (sql, args) => {
      calls.push({ sql, args });
      return {
        rows: sql.startsWith("SELECT id,name,item_ids")
          ? [{ id: "default", name: "默认收藏夹", item_ids: [] }]
          : [],
      };
    },
    pool = { query, connect: async () => ({ query, release() {} }) };
  await setFavoritesBatch(pool, "owner", ["a", "a", "b"], true);
  assert.deepEqual(
    calls.find((call) => call.sql.startsWith("INSERT INTO user_favorites"))
      .args,
    ["owner", ["a", "b"]],
  );
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1).sql, "COMMIT");
  await setFavoritesBatch(pool, "owner", ["a"], false);
  assert(calls.some((call) => /profile_id=\$1 AND item_id=ANY/.test(call.sql)));
  const count = calls.length;
  await assert.rejects(
    setFavoritesBatch(pool, "owner", Array(501).fill("x"), true),
    (error) => error.status === 400,
  );
  assert.equal(calls.length, count);
});

test("batch endpoint requires a session, derives its owner and supports credentialed allowed origins", async () => {
  const calls = [],
    query = async (sql, args) => {
      calls.push({ sql, args });
      return {
        rows: sql.includes("JOIN profiles")
          ? [{ id: "verified", username: "Alice" }]
          : sql.startsWith("SELECT id,name,item_ids")
            ? [{ id: "default", name: "默认收藏夹", item_ids: [] }]
            : [],
      };
    },
    pool = { query, connect: async () => ({ query, release() {} }) };
  const api = createTestApp(pool, {
    allowedOrigins: ["http://127.0.0.1:8787"],
  });
  const make = (token) => ({
    url: "https://atlas.test/api/favorites/batch",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    payload: JSON.stringify({
      itemIds: ["a", "b"],
      enabled: true,
      username: "Other",
    }),
  });
  assert.equal((await api.inject(make(""))).statusCode, 401);
  assert.equal((await api.inject(make("test"))).statusCode, 200);
  assert.equal(
    calls.find((item) => item.sql.startsWith("INSERT INTO user_favorites"))
      .args[0],
    "verified",
  );
  for (const method of ["GET", "OPTIONS"]) {
    const response = await api.inject({
      url: "https://atlas.test/api/health",
      method,
      headers: {
        host: "atlas.test",
        "x-forwarded-proto": "https",
        Origin: "http://127.0.0.1:8787",
      },
    });
    assert.equal(
      response.headers["access-control-allow-credentials"] ?? null,
      "true",
    );
  }
  const denied = await api.inject({
    url: "https://atlas.test/api/health",
    method: "OPTIONS",
    headers: {
      host: "atlas.test",
      "x-forwarded-proto": "https",
      Origin: "https://other.test",
    },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers["access-control-allow-origin"] ?? null, null);
});

function incoming(body, encoding = "gzip") {
  const stream = Readable.from([body]);
  stream.headers = { "content-encoding": encoding };
  return stream;
}
test("a large batch of library changes fits the gateway and arrives complete", async (t) => {
  const payload = { changes: [{ note: "歌曲".repeat(2200000) }] },
    original = JSON.stringify(payload);
  assert.ok(Buffer.byteLength(original) > requestLimits.wire);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/changes");
    assert.ok(options.body.byteLength < requestLimits.wire);
    const decoded = await readRequestBody(
      incoming(
        Buffer.from(options.body),
        new Headers(options.headers).get("Content-Encoding"),
      ),
    );
    assert.equal(decoded.toString(), original);
    return Response.json({ version: "v2" });
  });
  assert.equal((await apiRequest("/changes", { body: payload })).version, "v2");
});
test("gzip reader rejects malformed, unsupported and over-limit request bodies", async () => {
  await assert.rejects(
    readRequestBody(incoming(Buffer.from("bad"))),
    (error) => error.status === 400,
  );
  await assert.rejects(
    readRequestBody(incoming(Buffer.from("{}"), "br")),
    (error) => error.status === 415,
  );
  await assert.rejects(
    readRequestBody(incoming(Buffer.alloc(requestLimits.wire + 1), "identity")),
    (error) => error.status === 413,
  );
  const bomb = gzipSync(Buffer.alloc(requestLimits.decoded + 1));
  await assert.rejects(
    readRequestBody(incoming(bomb)),
    (error) => error.status === 413,
  );
});
test("an HTML gateway size rejection is exposed as a size error, not a retryable protocol failure", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("<html>too large</html>", { status: 413 }),
  );
  await assert.rejects(
    apiRequest("/changes", { body: { changes: [] } }),
    (error) =>
      error.status === 413 &&
      error.code === "REQUEST_TOO_LARGE" &&
      /编辑内容已保留/.test(error.message),
  );
});
test("a library response interrupted mid-body is still a retryable timeout", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async (_url, { signal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"version":'));
            signal.addEventListener(
              "abort",
              () => controller.error(signal.reason),
              { once: true },
            );
          },
        }),
      ),
  );
  const pending = apiRequest("/library", { timeout: 10 });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(pending, { name: "TimeoutError" });
  } finally {
    clearInterval(keepAlive);
  }
});

test("an unknown API path answers with a readable 404 instead of looking for a file", async (t) => {
  const app = createTestApp({ query: async () => ({ rows: [] }) });
  t.after(() => app.close());
  for (const method of ["GET", "POST"]) {
    const response = await app.inject({
      method,
      url: "/api/no-such-route",
      headers: { Origin: "https://test.local" },
    });
    assert.equal(response.statusCode, 404);
    assert.match(response.json().message, /没有这个接口/);
  }
});
