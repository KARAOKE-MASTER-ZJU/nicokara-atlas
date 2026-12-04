// 防捣乱的行为检查：按账号限流、状态页的修改统计、停用账号。数据库用 PGlite，只看接口结果。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  hashPassword,
  tokenHash,
} from "../../dist/modules/accounts/credentials.js";
import { editQuota, forgetQuota } from "../../dist/modules/catalog/quota.js";
import { forgetSiteStatus } from "../../dist/modules/status/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup() {
  forgetQuota();
  const db = await openTestDatabase();
  const ids = {};
  for (const [name, role] of [
    ["admin", "admin"],
    ["member", "user"],
  ]) {
    ids[name] = randomUUID();
    await db.query(
      "INSERT INTO profiles(id,username,password_hash,must_change_password,role) VALUES($1,$2,$3,false,$4)",
      [ids[name], name, await hashPassword("password-" + name), role],
    );
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(name + "-token"), ids[name]],
    );
  }
  const api = createTestApp(db, { readers: {} });
  const call = async (method, url, body, who = "admin") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(who ? { Cookie: "__Host-atlas_session=" + who + "-token" } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const songs = (n, prefix) => ({
    changes: Array.from({ length: n }, (_, i) => ({
      type: "song.create",
      data: { title: prefix + i },
    })),
  });
  const status = async (who) => {
    forgetSiteStatus();
    return (await call("GET", "/status", undefined, who)).body;
  };
  return { db, ids, call, songs, status };
}

// 设计要求：普通账号每小时改动条数有上限（这里调成 5 条测），超出整批不生效；管理员不限
test("普通账号每小时改动条数有上限，超出的一批整批不生效；管理员不受限", async () => {
  const { db, call, songs } = await setup();
  const limit = editQuota.perHour;
  editQuota.perHour = 5;
  try {
    assert.equal(
      (await call("POST", "/changes", songs(3, "a"), "member")).status,
      200,
    );
    const over = await call("POST", "/changes", songs(3, "b"), "member");
    assert.equal(over.status, 429);
    assert.equal(over.body.code, "EDIT_QUOTA");
    assert.equal(
      (await call("POST", "/changes", songs(2, "c"), "member")).status,
      200,
      "没超出的还能改",
    );
    assert.equal(
      (await call("POST", "/changes", songs(8, "d"))).status,
      200,
      "管理员不限",
    );
    const titles = (await call("GET", "/library")).body.songs.map(
      (s) => s.title,
    );
    assert.equal(titles.filter((t) => t.startsWith("b")).length, 0);
    assert.equal(titles.length, 3 + 2 + 8);
  } finally {
    editQuota.perHour = limit;
    await db.end();
  }
});

test("状态页给管理员列出近 24 小时普通账号改了多少、有没有被限流；其他人看不到", async () => {
  const { db, call, songs, status } = await setup();
  const limit = editQuota.perHour;
  editQuota.perHour = 4;
  try {
    await call("POST", "/changes", songs(3, "a"), "member");
    await call("POST", "/changes", songs(3, "b"), "member");
    await call("POST", "/changes", songs(2, "c"));
    const [editor, ...others] = (await status("admin")).editors;
    assert.equal(others.length, 0, "管理员自己的修改不列");
    assert.equal(editor.username, "member");
    assert.equal(editor.changes, 3);
    assert.ok(editor.throttledAt, "标出被限流过");
    assert.equal(editor.disabled, false);
    assert.deepEqual((await status("member")).editors, []);
    assert.deepEqual((await status(null)).editors, []);
  } finally {
    editQuota.perHour = limit;
    await db.end();
  }
});

test("管理员可以停用普通账号：停用后已有会话失效、不能登录；恢复后可以登录。管理员账号不能停用", async () => {
  const { db, ids, call, songs } = await setup();
  try {
    assert.equal(
      (
        await call(
          "PATCH",
          "/admin/users/" + ids.admin,
          { disabled: true },
          "member",
        )
      ).status,
      403,
      "普通账号不能停用别人",
    );
    assert.equal(
      (await call("PATCH", "/admin/users/" + ids.admin, { disabled: true }))
        .status,
      404,
      "管理员账号不能停用",
    );
    const off = await call("PATCH", "/admin/users/" + ids.member, {
      disabled: true,
    });
    assert.equal(off.status, 200);
    assert.equal(
      (await call("POST", "/changes", songs(1, "x"), "member")).status,
      401,
      "会话失效",
    );
    const login = (password) =>
      call("POST", "/users/login", { username: "member", password }, null);
    assert.equal((await login("password-member")).status, 403);
    await call("PATCH", "/admin/users/" + ids.member, { disabled: false });
    assert.equal((await login("password-member")).status, 200);
  } finally {
    await db.end();
  }
});
