import assert from "node:assert/strict";
import test from "node:test";
import { initializeRuntime } from "../../dist/runtime.js";
import {
  loginUser,
  registerUser,
} from "../../dist/modules/accounts/service.js";
import {
  createTestPool,
  openTestDatabase,
} from "../../../../tests/helpers/database.mjs";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

// 这里验证站点启动时的账号行为，各次启动的后台轮询不参与测试。
async function startSite(db, log) {
  const stopJobs = await initializeRuntime(db, false, log);
  stopJobs();
}

function startupLog() {
  const admins = [];
  return {
    admins,
    info(fields, message) {
      if (message === "初始管理员已创建") admins.push(fields);
    },
  };
}

test("空库启动时发放一次管理员密码，改密后可管理站点，重启保留新密码", async (t) => {
  const db = createTestPool();
  const api = createTestApp(db);
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const log = startupLog();
  await startSite(db, log);
  assert.equal(log.admins.length, 1);
  const { username, password: initial } = log.admins[0];
  assert.equal(username, "admin");
  const request = (url, token, body) =>
    api.inject({
      method: body ? "POST" : "GET",
      url,
      headers: token ? { authorization: "Bearer " + token } : {},
      payload: body,
    });
  for (const variant of ["admin", "Admin"]) {
    const duplicate = await request("/api/users/register", null, {
      username: variant,
      password: "另一个账号的口令",
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().message, "用户名已被使用");
  }
  async function login() {
    const response = await request("/api/users/login", null, {
      username,
      password: initial,
    });
    assert.equal(response.statusCode, 200);
    const session = response.json();
    assert.equal(session.role, "admin");
    assert.equal(session.must_change_password, true);
    return session.access_token;
  }
  const first = await login();
  assert.equal((await request("/api/users/logout", first, {})).statusCode, 200);
  assert.equal((await request("/api/users/session", first)).statusCode, 401);

  const token = await login();
  const unchanged = await request("/api/users/password", token, {
    oldPassword: initial,
    newPassword: initial,
  });
  assert.equal(unchanged.statusCode, 400);
  assert.equal(unchanged.json().message, "新密码不能与当前密码相同");
  const session = await request("/api/users/session", token);
  assert.equal(session.statusCode, 200);
  assert.equal(session.json().must_change_password, true);
  const protectedUrls = ["/api/favorites", "/api/admin/users"];
  for (const url of protectedUrls) {
    const denied = await request(url, token);
    assert.equal(denied.statusCode, 403, url);
    assert.equal(denied.json().message, "请先修改初始密码");
  }
  const changed = await request("/api/users/password", token, {
    oldPassword: initial,
    newPassword: "新的站点口令",
  });
  assert.equal(changed.statusCode, 200);
  const updated = changed.json();
  assert.equal(updated.must_change_password, false);
  for (const url of protectedUrls)
    assert.equal(
      (await request(url, updated.access_token)).statusCode,
      200,
      url,
    );

  await startSite(db, log);
  assert.equal(log.admins.length, 1);
  const current = await request("/api/users/login", null, {
    username,
    password: "新的站点口令",
  });
  assert.equal(current.statusCode, 200);
  assert.equal(current.json().must_change_password, false);
});

test("已有同名普通账号时，启动保留它的用户名、密码和分级", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  const password = "原有账号的口令";
  await registerUser(db, "Admin", password);
  const log = startupLog();
  await startSite(db, log);
  assert.equal(log.admins.length, 0);
  const account = await loginUser(db, "Admin", password);
  assert.equal(account.username, "Admin");
  assert.equal(account.role, "user");
  assert.equal(account.must_change_password, false);
});
