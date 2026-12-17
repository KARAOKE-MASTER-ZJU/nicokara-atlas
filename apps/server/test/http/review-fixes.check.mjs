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
  listFavoriteCollections,
  setFavoritesBatch,
} from "../../dist/modules/favorites/service.js";
import { listFavoriteItems } from "../../dist/modules/favorites/repository.js";
import {
  openTestDatabase,
  seedSongs,
} from "../../../../tests/helpers/database.mjs";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import {
  readRequestBody,
  requestLimits,
} from "@atlas/shared/node/request-body";

test("registration rejects invalid and duplicate accounts and preserves existing passwords", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  await registerUser(db, "Existing", "123456");
  for (const password of [undefined, "", "x".repeat(129)])
    await assert.rejects(
      registerUser(db, "New", password),
      (error) => error.status === 400,
    );
  const { rows } = await db.query("SELECT username FROM profiles");
  assert.deepEqual(rows, [{ username: "Existing" }]);

  await registerUser(db, "New", "custom-pass");
  await assert.rejects(
    registerUser(db, "existing", "replacement"),
    (error) => error.status === 409,
  );
  assert.equal(
    (await loginUser(db, "Existing", "123456")).username,
    "Existing",
  );
  assert.equal((await loginUser(db, "New", "custom-pass")).username, "New");
  await assert.rejects(
    loginUser(db, "New", "123456"),
    (error) => error.status === 401,
  );
});

test("batch favorites deduplicate items and roll back a failed collection update", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  const {
    rows: [owner],
  } = await db.query(
    "INSERT INTO profiles(id,username) VALUES(gen_random_uuid(),'Owner') RETURNING id",
  );
  await seedSongs(db, ["s_a", "s_b", "s_c", "s_blocked"]);
  const favorites = () => listFavoriteItems(db, owner.id);
  const collections = () => listFavoriteCollections(db, owner.id);
  await setFavoritesBatch(db, owner.id, ["s_a", "s_a", "s_b"], true);
  assert.deepEqual((await favorites()).toSorted(), ["s_a", "s_b"]);
  assert.deepEqual((await collections()).collections[0].itemIds, [
    "s_a",
    "s_b",
  ]);
  await setFavoritesBatch(db, owner.id, ["s_a"], false);

  await assert.rejects(
    setFavoritesBatch(db, owner.id, Array(501).fill("x"), true),
    (error) => error.status === 400,
  );
  // 让数据库拒绝一条收藏夹记录，检查同批写入的总收藏和收藏夹都回滚。
  await db.query(
    "ALTER TABLE user_favorite_collection_items ADD CHECK (false) NOT VALID",
  );
  await assert.rejects(
    setFavoritesBatch(db, owner.id, ["s_c", "s_blocked"], true),
  );
  assert.deepEqual(await favorites(), ["s_b"]);
  assert.deepEqual((await collections()).collections[0].itemIds, ["s_b"]);
});

test("batch endpoint requires a session and derives its owner", async (t) => {
  const db = await openTestDatabase();
  const api = createTestApp(db);
  t.after(async () => {
    await api.close();
    await db.end();
  });
  await seedSongs(db, ["s_a", "s_b"]);
  const alice = await registerUser(db, "Alice", "alice-pass");
  const other = await registerUser(db, "Other", "other-pass");
  const make = (token) => ({
    url: "https://atlas.test/api/favorites/batch",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    payload: JSON.stringify({
      itemIds: ["s_a", "s_b"],
      enabled: true,
      username: "Other",
    }),
  });
  assert.equal((await api.inject(make(""))).statusCode, 401);
  assert.equal((await api.inject(make(alice.access_token))).statusCode, 200);
  const favorites = async (session) => {
    const response = await api.inject({
      url: "/api/favorites",
      headers: { Authorization: "Bearer " + session.access_token },
    });
    assert.equal(response.statusCode, 200);
    return response.json();
  };
  assert.deepEqual((await favorites(alice)).toSorted(), ["s_a", "s_b"]);
  assert.deepEqual(await favorites(other), []);
});

test("credentialed requests and DELETE preflights respect the origin allowlist", async (t) => {
  const db = await openTestDatabase();
  const origin = "http://127.0.0.1:8787";
  const api = createTestApp(db, { allowedOrigins: [origin] });
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const read = await api.inject({ url: "/api/health", headers: { origin } });
  assert.equal(read.headers["access-control-allow-credentials"], "true");
  assert.equal(read.headers["cache-control"], "no-store");

  const preflight = (origin) =>
    api.inject({
      method: "OPTIONS",
      url: "/api/users/bilibili",
      headers: { origin, "access-control-request-method": "DELETE" },
    });
  const allowed = await preflight(origin);
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["cache-control"], "no-store");
  assert.equal(allowed.headers["access-control-allow-origin"], origin);
  assert.equal(allowed.headers["access-control-allow-credentials"], "true");
  assert.ok(
    allowed.headers["access-control-allow-methods"]
      .split(/,\s*/)
      .includes("DELETE"),
  );

  const denied = await preflight("https://other.test");
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers["cache-control"], "no-store");
  assert.equal(denied.headers["access-control-allow-origin"], undefined);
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
test("意外错误记录路由和故障信息，日志不含请求数据，客户端只收到通用提示", async (t) => {
  const app = createTestApp(null);
  t.after(() => app.close());
  const errors = [];
  t.mock.method(app.log, "error", (...args) => errors.push(args));
  app.post("/test/:id", async (request) => {
    throw Object.assign(new Error("database connection timed out"), {
      code: "ETIMEDOUT",
      headers: request.headers,
      body: request.body,
    });
  });
  const response = await app.inject({
    method: "POST",
    url: "/test/private-id?q=private-query",
    headers: {
      cookie: "session=private-cookie",
      authorization: "Bearer private-key",
    },
    payload: { value: "private-body" },
  });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { message: "服务器暂时无法处理请求" });
  assert.equal(errors.length, 1);
  assert.doesNotMatch(JSON.stringify(errors), /private-/);
  const [[entry]] = errors;
  assert.equal(entry.method, "POST");
  assert.equal(entry.route, "/test/:id");
  assert.equal(entry.error.message, "database connection timed out");
  assert.equal(entry.error.code, "ETIMEDOUT");
  assert.match(entry.error.stack, /\n\s+at /);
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
    assert.equal(response.headers["cache-control"], "no-store");
  }
});
