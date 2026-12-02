import "../../../tests/helpers/test-database-env.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createPool } from "../dist/infra/db/database.js";
import { readLibrary } from "../dist/modules/library/read.js";
import { saveLibrary } from "../dist/modules/library/write.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import {
  hashPassword,
  verifyPassword,
} from "../dist/domains/accounts/credentials.js";
import { favoriteCollectionSchema } from "../dist/domains/favorites/repository.js";
import bcrypt from "bcryptjs";
import {
  encryptBackup,
  decryptBackup,
} from "../dist/operations/backup/backup.js";
const pool = createPool();
const schema = process.env.ATLAS_TEST_SCHEMA;
if (!/^atlas_test_[a-z0-9_]+$/.test(schema || ""))
  throw new Error("ATLAS_TEST_SCHEMA must identify an isolated test schema");
await pool.query(`CREATE SCHEMA ${schema}`);
await pool.end();
const isolated = createPool(
  process.env.DATABASE_URL +
    (process.env.DATABASE_URL.includes("?") ? "&" : "?") +
    `options=${encodeURIComponent("-c search_path=" + schema)}`,
);
const fixture = {
  tags: [],
  tracks: [{ id: "test-track", title: "Test", aliases: [], tagIds: [] }],
  versions: [],
  videos: [],
};
const api = createTestApp(isolated);
const request = (route, method = "GET", data, headers = {}) =>
  api.inject({
    url: "https://test.local/api" + route,
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(data !== undefined ? { payload: JSON.stringify(data) } : {}),
  });
try {
  await isolated.query(
    await readFile(new URL("../resources/schema.sql", import.meta.url), "utf8"),
  );
  await isolated.query(favoriteCollectionSchema);
  const initial = await saveLibrary(isolated, fixture, null);
  const results = await Promise.allSettled([
    saveLibrary(isolated, { ...fixture, marker: "A" }, initial.version),
    saveLibrary(isolated, { ...fixture, marker: "B" }, initial.version),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    results.find((x) => x.status === "rejected").reason.code,
    "LIBRARY_CONFLICT",
  );
  const current = await readLibrary(isolated);
  const initialPassword = "first-password-local-test";
  const registration = await request("/users/register", "POST", {
    username: "测试用户",
    password: initialPassword,
  });
  assert.equal(registration.statusCode, 201);
  const cookieHeader = registration.headers["set-cookie"] ?? null;
  assert.match(
    cookieHeader,
    /HttpOnly; Secure; SameSite=Strict; Max-Age=2592000/,
  );
  const cookie = { Cookie: cookieHeader.split(";")[0] };
  assert.equal(
    (await request("/users/session", "GET", undefined, cookie)).statusCode,
    200,
  );
  const invalid = {
    ...fixture,
    versions: [
      { id: "invalid", trackId: "missing", displayName: "Test", tagIds: [] },
    ],
  };
  assert.equal(
    (
      await request(
        "/library",
        "PUT",
        { data: invalid, expectedVersion: current.version },
        cookie,
      )
    ).statusCode,
    400,
  );
  assert.equal((await readLibrary(isolated)).version, current.version);
  assert.equal(
    (
      await request("/library", "PUT", {
        data: fixture,
        expectedVersion: current.version,
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await request(
        "/library",
        "PUT",
        { data: fixture, expectedVersion: current.version },
        { ...cookie, Origin: "https://evil.test" },
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await request(
        "/favorites",
        "POST",
        { itemId: "cookie-item", enabled: true },
        { ...cookie, Origin: "https://evil.test" },
      )
    ).statusCode,
    403,
  );
  const user = await registration.json(),
    auth = { Authorization: "Bearer " + user.access_token };
  assert.equal(user.must_change_password, false);
  assert.equal(
    (
      await request("/users/register", "POST", {
        username: "测试用户",
        password: initialPassword,
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await request("/users/login", "POST", {
        username: "测试用户",
        password: "wrong",
      })
    ).statusCode,
    401,
  );
  const initialLogin = await request("/users/login", "POST", {
    username: "测试用户",
    password: initialPassword,
  });
  assert.equal(initialLogin.statusCode, 200);
  assert.equal(
    (await request("/favorites?username=" + encodeURIComponent("测试用户")))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await request(
        "/favorites",
        "POST",
        { itemId: "test-track", enabled: true },
        auth,
      )
    ).statusCode,
    200,
  );
  assert.deepEqual(
    await (
      await request("/favorites?username=someone-else", "GET", undefined, auth)
    ).json(),
    ["test-track"],
  );
  const other = await (
    await request("/users/register", "POST", {
      username: "另一用户",
      password: "other-password-local-test",
    })
  ).json();
  assert.deepEqual(
    await (
      await request(
        "/favorites?username=" + encodeURIComponent("测试用户"),
        "GET",
        undefined,
        { Authorization: "Bearer " + other.access_token },
      )
    ).json(),
    [],
  );
  assert.equal(
    (
      await request(
        "/users/password",
        "POST",
        { oldPassword: "wrong", newPassword: "a-secure-test-password" },
        auth,
      )
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await request(
        "/users/password",
        "POST",
        { oldPassword: initialPassword, newPassword: "" },
        auth,
      )
    ).statusCode,
    400,
  );
  const changed = await request(
    "/users/password",
    "POST",
    { oldPassword: initialPassword, newPassword: "a-secure-test-password" },
    auth,
  );
  assert.equal(changed.statusCode, 200);
  const newAuth = {
    Authorization: "Bearer " + (await changed.json()).access_token,
  };
  assert.equal(
    (await request("/favorites", "GET", undefined, auth)).statusCode,
    401,
  );
  assert.equal(
    (
      await request("/users/login", "POST", {
        username: "测试用户",
        password: initialPassword,
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await request("/users/login", "POST", {
        username: "测试用户",
        password: "a-secure-test-password",
      })
    ).statusCode,
    200,
  );
  await request(
    "/favorites",
    "POST",
    { itemId: "test-track", enabled: false },
    newAuth,
  );
  assert.deepEqual(
    await (await request("/favorites", "GET", undefined, newAuth)).json(),
    [],
  );
  await request("/users/logout", "POST", {}, newAuth);
  assert.equal(
    (await request("/favorites", "GET", undefined, newAuth)).statusCode,
    401,
  );
  const password = "test-only-" + randomUUID(),
    hash = await hashPassword(password);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword("wrong", hash), false);
  assert.equal(
    await verifyPassword(password, await bcrypt.hash(password, 10)),
    true,
  );
  await isolated.query(
    "INSERT INTO admins(id,email,password_hash) VALUES ($1,$2,$3)",
    [randomUUID(), "test@example.invalid", hash],
  );
  assert.equal(
    (
      await request("/admin/login", "POST", {
        email: "test@example.invalid",
        password: "wrong",
      })
    ).statusCode,
    401,
  );
  const login = await (
    await request("/admin/login", "POST", {
      email: "test@example.invalid",
      password,
    })
  ).json();
  assert.equal(
    (
      await (
        await request("/admin/session", "GET", undefined, {
          Authorization: "Bearer " + login.access_token,
        })
      ).json()
    ).admin,
    true,
  );
  assert.equal(
    (
      await (
        await request("/admin/session", "GET", undefined, {
          Authorization: "Bearer bad",
        })
      ).json()
    ).admin,
    false,
  );
  const plaintext = Buffer.from("test backup"),
    key = Buffer.alloc(32, 42),
    encrypted = encryptBackup(plaintext, key);
  assert.ok(decryptBackup(encrypted, key).equals(plaintext));
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptBackup(tampered, key));
  console.log(
    JSON.stringify({
      success: true,
      checks: [
        "atomic concurrent saves",
        "invalid relation rejection",
        "cross-origin rejection",
        "authenticated library writes",
        "account-scoped favorites",
        "password and session authentication",
        "encrypted backup integrity",
      ],
    }),
  );
} finally {
  await isolated.end();
  const cleanup = createPool();
  await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
  await cleanup.end();
}
