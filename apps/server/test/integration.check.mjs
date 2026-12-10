import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  bindTestAccount,
  openTestDatabase,
  seedSongs,
} from "../../../tests/helpers/database.mjs";
import { readCatalog } from "../dist/modules/catalog/read.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import bcrypt from "bcryptjs";
import {
  encryptBackup,
  decryptBackup,
} from "../dist/operations/backup/backup.js";

async function setupApi(t) {
  const db = await openTestDatabase();
  const api = createTestApp(db);
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const request = (route, method = "GET", data, headers = {}) =>
    api.inject({
      url: "https://test.local/api" + route,
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(data !== undefined ? { payload: JSON.stringify(data) } : {}),
    });
  return { db, request };
}

const initialPassword = "first-password-local-test";
async function registerMember(request) {
  const registration = await request("/users/register", "POST", {
    username: "测试用户",
    password: initialPassword,
  });
  assert.equal(registration.statusCode, 201);
  return registration;
}

test("member sessions protect catalog writes, roll back an invalid batch and reject conflicting edits", async (t) => {
  const { db, request } = await setupApi(t);
  const registration = await registerMember(request);
  await bindTestAccount(db, registration.json().username);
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
  const song = { type: "song.create", data: { title: "Test" } };
  // 普通用户先建歌，再把已收录的资源挂到不存在的歌，整批应回滚。
  const videoId = "v_existing";
  await db.query(
    `INSERT INTO videos(id,bvid,cid,title,source)
     VALUES ($1,'BV1xx411c7mD',1001,'已收录资源','submission')`,
    [videoId],
  );
  const before = await readCatalog(db);
  const invalid = await request(
    "/changes",
    "POST",
    {
      changes: [
        song,
        { type: "video.update", id: videoId, data: { songId: "s_missing" } },
      ],
    },
    cookie,
  );
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().code, "SONG_MISSING");
  assert.deepEqual(await readCatalog(db), before);
  assert.equal(
    (await request("/changes", "POST", { changes: [song] })).statusCode,
    401,
  );
  assert.equal(
    (
      await request(
        "/changes",
        "POST",
        { changes: [song] },
        { ...cookie, Origin: "https://evil.test" },
      )
    ).statusCode,
    403,
  );
  // 两个请求从同一版本修改歌曲备注，只有一个能保存。
  const created = await (
    await request("/changes", "POST", { changes: [song] }, cookie)
  ).json();
  const [{ id: songId, updatedAt }] = created.records;
  const notes = ["A", "B"];
  const edits = await Promise.all(
    notes.map((note) =>
      request(
        "/songs/" + songId,
        "PATCH",
        { expected: updatedAt, note },
        cookie,
      ),
    ),
  );
  assert.deepEqual(edits.map((edit) => edit.statusCode).sort(), [200, 409]);
  assert.equal(
    edits.find((edit) => edit.statusCode === 409).json().code,
    "STALE",
  );
  const saved = (await readCatalog(db)).songs.find((row) => row.id === songId);
  assert.equal(
    saved.note,
    notes[edits.findIndex((edit) => edit.statusCode === 200)],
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
});

test("favorites follow the session owner and old credentials expire after password changes and logout", async (t) => {
  const { db, request } = await setupApi(t);
  await seedSongs(db, ["s_test_track"]);
  const registration = await registerMember(request);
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
        { itemId: "s_test_track", enabled: true },
        auth,
      )
    ).statusCode,
    200,
  );
  assert.deepEqual(
    await (
      await request("/favorites?username=someone-else", "GET", undefined, auth)
    ).json(),
    ["s_test_track"],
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
    { itemId: "s_test_track", enabled: false },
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
});

test("用户名登录后只有管理员可以管理账号", async (t) => {
  const { db, request } = await setupApi(t);
  await registerMember(request);
  // 已有的 bcrypt 密码同样可以通过统一的登录入口校验。
  await db.query(
    "INSERT INTO profiles(id,username,password_hash,must_change_password,role) VALUES ($1,$2,$3,false,'admin')",
    [randomUUID(), "站点管理员", await bcrypt.hash(initialPassword, 10)],
  );
  for (const [username, role, status] of [
    ["测试用户", "user", 403],
    ["站点管理员", "admin", 200],
  ]) {
    const login = await request("/users/login", "POST", {
      username,
      password: initialPassword,
    });
    assert.equal(login.statusCode, 200);
    assert.equal(login.json().role, role);
    const cookie = { Cookie: login.headers["set-cookie"].split(";")[0] };
    const users = await request("/admin/users", "GET", undefined, cookie);
    assert.equal(users.statusCode, status);
  }
});

test("encrypted backups round-trip and reject tampered ciphertext", () => {
  const plaintext = Buffer.from("test backup"),
    key = Buffer.alloc(32, 42),
    encrypted = encryptBackup(plaintext, key);
  assert.ok(decryptBackup(encrypted, key).equals(plaintext));
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptBackup(tampered, key));
});
