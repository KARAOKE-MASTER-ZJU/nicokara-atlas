// API Key 的权限（keys/permissions.ts）：Key 走和人一样的曲库写入接口，只能改被授予的字段；每个 Key 自己的存储。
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
  const video = (id, data) => ({
    type: "video.create",
    id,
    data: {
      bvid: "BV1" + id.slice(-2) + "411c7mA",
      cid: 1001,
      title: "歌 " + id,
      durationSec: 240,
      ...data,
    },
  });
  await call("POST", "/changes", {
    changes: [
      { type: "song.create", id: "s_one", data: { title: "一" } },
      video("v_a1", { vocal: "unknown" }),
      video("v_a2", { vocal: "unknown", keywords: ["live"], note: "备注" }),
    ],
  });
  const read = async (id) =>
    (await call("GET", "/library?all=1")).body.videos.find((v) => v.id === id);
  return { db, call, worker, read };
}

test("人声检测 Key 用统一的写入接口改人声：别的字段不动，操作日志记在这个 Key 名下", async () => {
  const { db, worker, read } = await setup();
  try {
    const vocal = await worker(["vocal"], []);
    const patched = await vocal("PATCH", "/videos/v_a2", { vocal: "off" });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const after = await read("v_a2");
    assert.equal(after.vocal, "off");
    assert.deepEqual(after.keywords, ["live"]);
    assert.equal(after.note, "备注");
    const batch = await vocal("POST", "/changes", {
      changes: [{ type: "video.update", id: "v_a1", data: { vocal: "on" } }],
    });
    assert.equal(batch.status, 200, JSON.stringify(batch.body));
    assert.equal((await read("v_a1")).vocal, "on");
    const actors = await db.query(
      "SELECT DISTINCT actor FROM audit_log WHERE entity_id IN ('v_a1','v_a2') AND action='update'",
    );
    assert.deepEqual(
      actors.rows.map((r) => r.actor.split(":")[0]),
      ["key"],
    );
  } finally {
    await db.end();
  }
});

test("Key 只能改被授予的字段：别的字段、新建、删除、撤回都拒绝，整批不生效", async () => {
  const { db, call, worker, read } = await setup();
  try {
    const vocal = await worker(["vocal"], []);
    const importer = await worker(["import"], ["import:lovelive"]);
    for (const [who, method, url, body] of [
      [vocal, "PATCH", "/videos/v_a1", { title: "改标题" }],
      [vocal, "PATCH", "/videos/v_a1", { vocal: "on", songId: "s_one" }],
      [vocal, "PATCH", "/songs/s_one", { title: "改歌名" }],
      [vocal, "POST", "/songs", { title: "新歌" }],
      [vocal, "DELETE", "/videos/v_a1", {}],
      [
        vocal,
        "POST",
        "/changes",
        {
          changes: [
            { type: "video.update", id: "v_a1", data: { vocal: "on" } },
            { type: "video.update", id: "v_a2", data: { status: "rejected" } },
          ],
        },
      ],
      [importer, "PATCH", "/videos/v_a1", { vocal: "on" }],
    ]) {
      const response = await who(method, url, body);
      assert.equal(response.status, 403, method + " " + url);
      assert.equal(response.body.code, "KEY_FORBIDDEN", method + " " + url);
    }
    const [entry] = (await call("GET", "/audit?entity=video&id=v_a1")).body;
    assert.equal((await vocal("GET", "/admin/audit")).status, 403);
    assert.equal(
      (
        await vocal("POST", "/admin/revert", {
          auditIds: [entry.id],
          apply: true,
        })
      ).status,
      403,
    );
    assert.equal((await read("v_a1")).vocal, "unknown", "整批都没生效");
    assert.equal((await read("v_a1")).songId, null);
    assert.equal(
      (await call("PATCH", "/videos/v_a1", { vocal: "off", title: "人改的" }))
        .status,
      200,
      "登录账号照常",
    );
  } finally {
    await db.end();
  }
});

test("每个 Key 一块自己的存储：能读写删，别的 Key 看不到；带 expected 写时被别人先改过就 409；吊销后一并删除", async () => {
  const { db, call, worker } = await setup();
  try {
    const a = await worker(["vocal"], []);
    const b = await worker(["import"], []);
    assert.equal((await a("GET", "/workers/storage/checks")).status, 404);
    const saved = await a("PUT", "/workers/storage/checks", {
      value: { v_a1: { result: "undecided" } },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual((await a("GET", "/workers/storage/checks")).body.value, {
      v_a1: { result: "undecided" },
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
