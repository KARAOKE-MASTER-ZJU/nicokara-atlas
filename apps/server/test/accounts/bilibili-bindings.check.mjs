import test from "node:test";
import assert from "node:assert/strict";
import { bilibili } from "../../dist/infra/bilibili/runtime.js";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

async function fixture(t, options = {}) {
  const db = await openTestDatabase();
  const cards = new Map();
  const api = createTestApp(db, {
    readUserCard: async (mid) => cards.get(mid) ?? null,
    ...options,
  });
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const send = (token, path, body = {}, method = "POST", ip = "local") =>
    api.inject({
      method,
      url: path.startsWith("/api/") ? path : "/api/users/" + path,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
        "x-real-ip": ip,
      },
      ...(method === "GET" ? {} : { payload: body }),
    });
  async function register(name) {
    const response = await send(null, "register", {
      username: name,
      password: "旧密码",
    });
    assert.equal(response.statusCode, 201);
    const registration = response.json();
    const call = (path, body, method, ip) =>
      send(registration.access_token, path, body, method, ip);
    return {
      registration,
      call,
      async challenge(mid) {
        const response = await call("bilibili/challenge", { mid });
        assert.equal(response.statusCode, 200);
        return response.json();
      },
      verify: (ip) => call("bilibili/verify", {}, "POST", ip),
      session: async () => (await call("session", {}, "GET")).json(),
    };
  }
  return { api, db, cards, register, send };
}

test("同一会话的编辑权限随当前绑定生效和撤销，未绑定的受信任账号仍能编辑", async (t) => {
  const { db, cards, register } = await fixture(t);
  const user = await register("编辑者");
  const fullLibrary = "/api/library?all=1";
  const searchUrl = "/api/bilibili-search?keyword=Palette";
  const addSong = (id) => user.call("/api/songs", { id, title: "Palette" });
  const get = (url) => user.call(url, {}, "GET");
  function needsBinding(response) {
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, "BILIBILI_BIND_REQUIRED");
  }
  // 搜索服务已有结果时，ECS 也必须先核对请求者。
  const results = {
    success: true,
    items: [{ bvid: "BV1aa411c7mA", title: "Palette" }],
  };
  t.mock.method(bilibili, "search", async () => ({
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=600",
      "Access-Control-Allow-Origin": "*",
    },
    body: results,
  }));

  needsBinding(await addSong("s_palette"));
  needsBinding(await get(fullLibrary));
  needsBinding(await get(searchUrl));
  assert.equal((await get("/api/library")).statusCode, 200);

  const mid = "101";
  const { code } = await user.challenge(mid);
  cards.set(mid, { mid, name: "昵称", sign: code, level: 4 });
  assert.equal((await user.verify()).statusCode, 200);
  assert.equal((await addSong("s_palette")).statusCode, 201);
  assert.deepEqual(
    (await get(fullLibrary)).json().songs.map((song) => song.id),
    ["s_palette"],
  );
  const search = await get(searchUrl);
  assert.deepEqual(search.json(), results);
  assert.equal(search.headers["cache-control"], "no-store");
  assert.equal(search.headers["access-control-allow-origin"], undefined);

  assert.equal((await user.call("bilibili", {}, "DELETE")).statusCode, 200);
  needsBinding(await get(searchUrl));
  needsBinding(await addSong("s_second"));
  await db.query("UPDATE profiles SET role='trusted' WHERE username=$1", [
    user.registration.username,
  ]);
  assert.equal((await addSong("s_second")).statusCode, 201);
});

test("ECS 搜索只对白名单来源放行跨域预检，实际搜索需要登录", async (t) => {
  const site = "https://catalog.test";
  const { api } = await fixture(t, { allowedOrigins: [site] });
  const url = "/api/bilibili-search?keyword=Palette";
  const preflight = (origin) =>
    api.inject({
      method: "OPTIONS",
      url,
      headers: {
        origin,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
  const allowed = await preflight(site);
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["access-control-allow-origin"], site);
  const denied = await preflight("https://other.test");
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers["access-control-allow-origin"], undefined);
  const anonymous = await api.inject({ url, headers: { origin: site } });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.headers["access-control-allow-origin"], site);
  assert.equal(anonymous.headers["cache-control"], "no-store");
});

test("停用账号会解除他人的关联绑定，领码和进行中的验证都受限，关联账号全部恢复后才能再绑", async (t) => {
  const reading = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const cards = new Map();
  let pausedMid;
  const { db, register } = await fixture(t, {
    readUserCard: async (mid) => {
      if (mid === pausedMid) {
        reading.resolve();
        await resume.promise;
      }
      return cards.get(mid);
    },
  });
  const admin = await register("站长");
  const owner = await register("原账号");
  const holder = await register("接手账号");
  const applicant = await register("待绑定账号");
  await db.query("UPDATE profiles SET role='admin' WHERE username=$1", [
    admin.registration.username,
  ]);
  const users = (await admin.call("/api/admin/users", {}, "GET")).json().users;
  async function setDisabled(user, disabled) {
    const id = users.find(
      (row) => row.username === user.registration.username,
    ).id;
    assert.equal(
      (await admin.call("/api/admin/users/" + id, { disabled }, "PATCH"))
        .statusCode,
      200,
    );
  }
  async function sign(user, mid) {
    const { code } = await user.challenge(mid);
    cards.set(mid, { mid, name: "昵称", sign: code, level: 4 });
  }
  async function bind(user, mid) {
    await sign(user, mid);
    assert.equal((await user.verify()).statusCode, 200);
  }
  function assertBlocked(response) {
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, "BILIBILI_BLOCKED");
  }

  await bind(owner, "101");
  await bind(owner, "202");
  await bind(owner, "303");
  await bind(holder, "101");
  await sign(applicant, "202");
  pausedMid = "202";
  const verification = applicant.verify();
  await reading.promise;
  try {
    await setDisabled(owner, true);
  } finally {
    resume.resolve();
  }
  assertBlocked(await verification);
  assert.equal((await applicant.session()).bilibili_mid, null);
  assert.equal((await holder.session()).bilibili_mid, null);
  assertBlocked(await admin.call("bilibili/challenge", { mid: "303" }));

  await setDisabled(holder, true);
  await setDisabled(owner, false);
  assertBlocked(await applicant.call("bilibili/challenge", { mid: "101" }));
  await setDisabled(holder, false);
  await bind(applicant, "101");
  assert.equal((await applicant.session()).bilibili_mid, "101");
});

test("签名和等级都通过才绑定，登录、改密与解绑后都能读到当前绑定", async (t) => {
  const { cards, register, send } = await fixture(t);
  const user = await register("青空");
  assert.equal(user.registration.bilibili_mid, null);
  assert.equal(user.registration.bilibili_name, null);
  const mid = "9007199254740993";
  const { code } = await user.challenge(mid);
  assert.match(code, /^nk-[a-z0-9]{6}$/);
  const card = { mid, name: "青空的昵称", sign: "原签名", level: 3 };
  cards.set(mid, card);
  assert.equal((await user.verify()).json().code, "BILIBILI_CODE_MISSING");
  card.sign += " " + code;
  card.level = 2;
  assert.equal((await user.verify()).json().code, "BILIBILI_LEVEL");
  assert.equal((await user.session()).bilibili_mid, null);
  card.level = 3;
  assert.equal((await user.verify()).statusCode, 200);
  const checkBound = (profile) => {
    assert.equal(profile.bilibili_mid, mid);
    assert.equal(profile.bilibili_name, card.name);
  };
  checkBound(await user.session());
  checkBound(
    (
      await send(null, "login", { username: "青空", password: "旧密码" })
    ).json(),
  );
  const changed = (
    await user.call("password", {
      oldPassword: "旧密码",
      newPassword: "新密码",
    })
  ).json();
  checkBound(changed);
  assert.equal(
    (await send(changed.access_token, "bilibili", {}, "DELETE")).statusCode,
    200,
  );
  const session = (
    await send(changed.access_token, "session", {}, "GET")
  ).json();
  assert.equal(session.bilibili_mid, null);
  assert.equal(session.bilibili_name, null);
});

test("两人换绑同一 UID 时只有一人成功，另一人的原绑定保留，释放的 UID 可以重新绑定", async (t) => {
  const { db, cards, register } = await fixture(t);
  const users = [await register("青空"), await register("白云")];
  const oldMids = ["101", "202"];
  for (const [i, user] of users.entries()) {
    const mid = oldMids[i];
    const { code } = await user.challenge(mid);
    cards.set(mid, { mid, name: "原昵称", sign: code, level: 4 });
    assert.equal((await user.verify()).statusCode, 200);
  }
  const mid = "303";
  const challenges = await Promise.all(
    users.map((user) => user.challenge(mid)),
  );
  cards.set(mid, {
    mid,
    name: "新昵称",
    sign: challenges.map(({ code }) => code).join(" "),
    level: 4,
  });
  const results = await Promise.all(users.map((user) => user.verify()));
  const winner = results.findIndex((result) => result.statusCode === 200);
  assert.notEqual(winner, -1);
  const loser = 1 - winner;
  assert.equal(results[loser].json().code, "BILIBILI_TAKEN");
  assert.equal((await users[winner].session()).bilibili_mid, mid);
  assert.equal((await users[loser].session()).bilibili_mid, oldMids[loser]);
  assert.equal(
    (await users[loser].call("bilibili/challenge", { mid })).json().code,
    "BILIBILI_TAKEN",
  );
  const released = oldMids[winner];
  const { code } = await users[loser].challenge(released);
  cards.get(released).sign = code;
  assert.equal((await users[loser].verify()).statusCode, 200);
  assert.equal((await users[loser].session()).bilibili_mid, released);
  const history = await db.query(
    "SELECT unbound_at IS NULL AS active FROM bilibili_bindings WHERE mid=$1 ORDER BY id",
    [released],
  );
  assert.deepEqual(
    history.rows.map((row) => row.active),
    [false, true],
  );
});

test("读取签名期间重新领码，旧验证作废；过期后签名里的验证码也不能再用", async (t) => {
  const reading = Promise.withResolvers();
  const signed = Promise.withResolvers();
  const { register } = await fixture(t, {
    readUserCard: async () => {
      reading.resolve();
      return signed.promise;
    },
  });
  const user = await register("青空");
  const mid = "101";
  const first = await user.challenge(mid);
  const verifying = user.verify();
  await reading.promise;
  const replacement = await user.challenge("202");
  signed.resolve({ mid, name: "旧卡片", sign: first.code, level: 4 });
  assert.equal((await verifying).json().code, "BILIBILI_NO_CHALLENGE");
  t.mock.method(Date, "now", () => Date.parse(replacement.expiresAt));
  assert.equal((await user.verify()).json().code, "BILIBILI_NO_CHALLENGE");
  assert.equal((await user.session()).bilibili_mid, null);
});

test("同一账号每分钟最多验证五次，换 IP 仍计入；其他账号独立计数", async (t) => {
  const { cards, register } = await fixture(t, { bilibiliMinLevel: 0 });
  const user = await register("青空");
  await user.challenge("101");
  for (let n = 0; n < 5; n++)
    assert.equal(
      (await user.verify("192.0.2.1")).json().code,
      "BILIBILI_UID_NOT_FOUND",
    );
  assert.equal((await user.verify("192.0.2.2")).statusCode, 429);
  const other = await register("白云");
  const { code } = await other.challenge("202");
  cards.set("202", { mid: "202", name: "新用户", sign: code, level: 0 });
  assert.equal((await other.verify("192.0.2.1")).statusCode, 200);
  assert.equal((await other.session()).bilibili_mid, "202");
});
