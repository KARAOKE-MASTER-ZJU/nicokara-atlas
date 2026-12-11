import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword } from "../../dist/modules/accounts/credentials.js";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

test("首次改密前只能查会话、改密码和退出，改密后才能访问收藏和管理接口", async (t) => {
  const db = await openTestDatabase();
  const api = createTestApp(db);
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const initial = "首次登录口令";
  await db.query(
    "INSERT INTO profiles (id,username,password_hash,role,must_change_password) VALUES (gen_random_uuid(),'站长',$1,'admin',true)",
    [await hashPassword(initial)],
  );
  const request = (url, token, body) =>
    api.inject({
      method: body ? "POST" : "GET",
      url,
      headers: token ? { authorization: "Bearer " + token } : {},
      payload: body,
    });
  async function login() {
    const response = await request("/api/users/login", null, {
      username: "站长",
      password: initial,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().must_change_password, true);
    return response.json().access_token;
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
});
