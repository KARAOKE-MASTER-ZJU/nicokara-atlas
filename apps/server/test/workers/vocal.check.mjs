// 外挂模块接口的行为检查：人声工作程序交结论（只替换「未标注Vocal」）、每个 Key 自己的存储。
// 数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup() {
  const db = await openTestDatabase();
  const id = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,'admin',false,'admin')",
    [id],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("admin-token"), id],
  );
  const api = createTestApp(db, { readers: {} });
  const call = async (method, url, body, token = "admin-token") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : null,
    };
  };
  /** 添加一个工作程序并发心跳 */
  const worker = async (scopes, capabilities) => {
    const created = await call("POST", "/keys", { name: "w", scopes });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const token = created.body.token;
    await call(
      "POST",
      "/workers/heartbeat",
      { version: "1", capabilities },
      token,
    );
    return (method, url, body) => call(method, url, body, token);
  };
  const video = (id, tagIds, extra = {}) => ({
    type: "video.create",
    id,
    data: {
      bvid: "BV1" + id.slice(-2) + "411c7mA",
      title: "歌 " + id,
      durationSec: 240,
      tagIds,
      ...extra,
    },
  });
  await call("POST", "/changes", {
    changes: [
      video("v_a1", ["vocal-unmarked"]),
      video("v_a2", ["on"]),
      video("v_a3", ["vocal-unmarked", "live"]),
    ],
  });
  const tags = async (id) =>
    (await call("GET", "/library?all=1")).body.videos
      .find((v) => v.id === id)
      .tagIds.sort();
  return { db, call, worker, tags };
}

test("Key 能设资源的人声：换掉原来的人声标签、别的标签保留；操作日志记在这个 Key 名下", async () => {
  const { db, worker, tags } = await setup();
  try {
    const vocal = await worker(["vocal"], ["vocal"]);
    const set = (videoId, value) =>
      vocal("PUT", "/vocal/videos/" + videoId, { vocal: value });
    assert.equal((await set("v_a3", "on")).status, 200);
    assert.deepEqual(await tags("v_a3"), ["live", "on"]);
    assert.equal(
      (await set("v_a3", "off")).status,
      200,
      "已有的 On 也能改，改不改由程序决定",
    );
    assert.deepEqual(await tags("v_a3"), ["live", "off"]);
    assert.equal((await set("v_nope", "on")).status, 404);
    const actors = await db.query(
      "SELECT DISTINCT actor FROM audit_log WHERE entity_id = 'v_a3' AND action='update'",
    );
    assert.deepEqual(
      actors.rows.map((r) => r.actor.split(":")[0]),
      ["key"],
    );
  } finally {
    await db.end();
  }
});

test("只有带人声权限的 Key 能改人声", async () => {
  const { db, call, worker, tags } = await setup();
  try {
    const importer = await worker(["import"], ["import:lovelive"]);
    const body = { vocal: "on" };
    assert.equal(
      (await importer("PUT", "/vocal/videos/v_a1", body)).status,
      403,
    );
    assert.equal((await call("PUT", "/vocal/videos/v_a1", body)).status, 403);
    assert.deepEqual(await tags("v_a1"), ["vocal-unmarked"]);
  } finally {
    await db.end();
  }
});

test("每个 Key 一块自己的存储：能读写删，别的 Key 看不到；带 expected 写时被别人先改过就 409；吊销后一并删除", async () => {
  const { db, call, worker } = await setup();
  try {
    const a = await worker(["vocal"], ["vocal"]);
    const b = await worker(["import"], []);
    assert.equal((await a("GET", "/workers/storage/checks")).status, 404);
    const saved = await a("PUT", "/workers/storage/checks", {
      value: { v_a1: { result: "review" } },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual((await a("GET", "/workers/storage/checks")).body.value, {
      v_a1: { result: "review" },
    });
    assert.equal(
      (await b("GET", "/workers/storage/checks")).status,
      404,
      "别的 Key 看不到",
    );
    assert.equal(
      (await call("GET", "/workers/storage/checks")).status,
      403,
      "登录账号不能用",
    );
    const next = await a("PUT", "/workers/storage/checks", {
      value: { v_a1: { result: "failed" } },
      expected: saved.body.updatedAt,
    });
    assert.equal(next.status, 200);
    assert.equal(
      (
        await a("PUT", "/workers/storage/checks", {
          value: {},
          expected: saved.body.updatedAt,
        })
      ).status,
      409,
      "基于旧副本的写入不覆盖",
    );
    assert.equal(
      (await a("PUT", "/workers/storage/big", { value: "x".repeat(1100000) }))
        .status,
      413,
    );
    const [key] = (await call("GET", "/workers")).body.filter((w) =>
      w.scopes.includes("vocal"),
    );
    await call("DELETE", "/keys/" + key.id, {});
    const left = await db.query("SELECT count(*)::int AS n FROM key_storage");
    assert.equal(left.rows[0].n, 0);
  } finally {
    await db.end();
  }
});
