// API Key 的权限（keys/permissions.ts）：Key 走和人一样的曲库写入接口，只能改被授予的字段；每个 Key 自己的存储。
// 数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { STORAGE_LIMITS } from "../../dist/modules/keys/storage.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup(readers = {}) {
  const db = await openTestDatabase();
  const id = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,role) VALUES($1,'admin','admin')",
    [id],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("admin-token"), id],
  );
  const api = createTestApp(db, { readers });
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
  const issue = async (scopes) => {
    const created = await call("POST", "/keys", { name: "w", scopes });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const request = (method, url, body) =>
      call(method, url, body, created.body.token);
    // 压缩后再传，和 worker 存状态一样：接近上限的存储压完很小，不会先撞上请求体上限
    request.gzip = async (method, url, body) => {
      const response = await api.inject({
        method,
        url: "https://test.local/api" + url,
        headers: {
          Authorization: "Bearer " + created.body.token,
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
        },
        payload: gzipSync(JSON.stringify(body)),
      });
      return {
        status: response.statusCode,
        body: response.body ? response.json() : null,
      };
    };
    return { id: created.body.id, request };
  };
  /** 添加一个工作程序并发心跳 */
  const worker = async (scopes, capabilities) => {
    const { request } = await issue(scopes);
    await request("POST", "/workers/heartbeat", { version: "1", capabilities });
    return request;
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
  return { db, call, worker, issue, read, video };
}

test("人声检测 Key 用统一的写入接口改人声：别的字段不动，操作日志记在这个 Key 名下", async () => {
  const { db, call, worker, read } = await setup();
  try {
    const vocal = await worker(["vocal"], []);
    const patched = await vocal("PATCH", "/videos/v_a2", { vocal: "off" });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const after = await read("v_a2");
    assert.equal(after.vocal, "off");
    // 写入回执不带合集信息（只在全量曲库里给）
    const { season, ...receipt } = after;
    assert.equal(season, null);
    assert.deepEqual(patched.body.records, [receipt]);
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
    await call("PATCH", "/videos/v_a2", { status: "rejected" });
    const hidden = await vocal("PATCH", "/videos/v_a2", { vocal: "on" });
    assert.equal(hidden.status, 200);
    assert.deepEqual(hidden.body.records, [
      { id: "v_a2", updatedAt: (await read("v_a2")).updatedAt },
    ]);
  } finally {
    await db.end();
  }
});

test("两个人声程序写入各自的分数，人工改人声保留分数，未检测的资源省略分数", async (t) => {
  const { db, call, worker } = await setup();
  t.after(() => db.end());
  const panns = await worker(["vocal"], []);
  const kim = await worker(["vocal"], []);
  const url = "/videos/v_a1";
  const before = (await call("GET", "/library")).body;
  const at = "2026-12-16T09:46:57.123456+00:00";
  const first = { "panns-mobilenetv2": { mean: null, at } };
  const second = {
    "kim-vocal-2": { mean: 0.71, coverage: 0.82, at: "2026-12-16T17:40:00Z" },
  };
  assert.equal((await panns("PATCH", url, { vocalScores: first })).status, 200);
  assert.equal(
    (await kim("PATCH", url, { vocalScores: second, vocal: "on" })).status,
    200,
  );
  assert.equal((await call("PATCH", url, { vocal: "off" })).status, 200);
  const { videos } = (await call("GET", "/library?all=1")).body;
  const saved = videos.find((v) => v.id === "v_a1");
  assert.equal(saved.vocal, "off");
  assert.deepEqual(saved.vocalScores, { ...first, ...second });
  assert.equal("vocalScores" in videos.find((v) => v.id === "v_a2"), false);
  const publicCatalog = (await call("GET", "/library")).body;
  assert.equal(
    "vocalScores" in publicCatalog.videos.find((v) => v.id === "v_a1"),
    false,
    "公开曲库不返回人声分数",
  );
  const delta = await call(
    "GET",
    "/library/delta?" +
      new URLSearchParams({ since: before.version, epoch: before.epoch }),
  );
  assert.equal(delta.status, 200);
  assert.equal(delta.body.mode, "delta");
  const changed = delta.body.upsertedVideos.find((v) => v.id === "v_a1");
  assert.ok(changed, "改过人声的资源出现在增量里");
  assert.equal("vocalScores" in changed, false, "增量同样不返回人声分数");
  const replacement = { "panns-mobilenetv2": { mean: 0.061, at } };
  await panns("PATCH", url, { vocalScores: replacement });
  const after = (await call("GET", "/library?all=1")).body.videos.find(
    (v) => v.id === "v_a1",
  );
  assert.deepEqual(after.vocalScores, { ...replacement, ...second });
  assert.equal(after.vocal, "off");
});

test("人声检测候选接口只返回公开可用且未判断人声的资源，只带检测需要的字段", async () => {
  const { db, call, worker, video } = await setup();
  try {
    const vocal = await worker(["vocal"], []);
    const at = "2026-12-16T09:46:57Z";
    const scores = { "panns-mobilenetv2": { mean: 0.2, at } };
    const created = await call("POST", "/changes", {
      changes: [
        video("v_b1", { status: "unreviewed" }),
        video("v_b2", { note: "带分数" }),
        video("v_b3", { vocal: "on" }),
        video("v_b4", { vocal: "off" }),
        video("v_b5", { available: false }),
        video("v_b6", { status: "pending" }),
        video("v_b7", { status: "rejected" }),
      ],
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(
      (await vocal("PATCH", "/videos/v_b2", { vocalScores: scores })).status,
      200,
    );
    const response = await vocal("GET", "/workers/vocal/candidates");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(
      response.body.videos.map((item) => item.id),
      ["v_a1", "v_a2", "v_b1", "v_b2"],
    );
    const plain = response.body.videos.find((item) => item.id === "v_a2");
    assert.match(plain.updatedAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(plain, {
      id: "v_a2",
      bvid: "BV1a2411c7mA",
      page: 1,
      cid: 1001,
      durationSec: 240,
      vocal: "unknown",
      available: true,
      updatedAt: plain.updatedAt,
    });
    const scored = response.body.videos.find((item) => item.id === "v_b2");
    assert.deepEqual(scored.vocalScores, scores);
  } finally {
    await db.end();
  }
});

test("人声检测候选接口要有 reportVocal 权限的 Key 才能读", async () => {
  const { db, call, worker, issue } = await setup();
  try {
    const vocal = await worker(["vocal"], []);
    assert.equal((await vocal("GET", "/workers/vocal/candidates")).status, 200);
    for (const scopes of [["review"], ["collect"], ["import"]]) {
      const { request } = await issue(scopes);
      const response = await request("GET", "/workers/vocal/candidates");
      assert.equal(response.status, 403, scopes.join(","));
      assert.equal(response.body.code, "KEY_FORBIDDEN");
    }
    assert.equal(
      (await call("GET", "/workers/vocal/candidates", undefined, "atk_forged"))
        .status,
      401,
    );
    assert.equal(
      (await call("GET", "/workers/vocal/candidates")).status,
      200,
      "登录账号可以读公开候选",
    );
  } finally {
    await db.end();
  }
});

test("拒绝人工和无权限的 Key 改分数，格式错误时人声与分数都不写入", async (t) => {
  const { db, call, worker, read } = await setup();
  t.after(() => db.end());
  const review = await worker(["review"], []);
  const vocal = await worker(["vocal"], []);
  const score = { mean: 0.15, at: "2026-12-16T09:46:57Z" };
  const url = "/videos/v_a1";
  for (const request of [call, review]) {
    assert.equal(
      (await request("PATCH", url, { vocalScores: { panns: score } })).status,
      403,
    );
  }
  for (const vocalScores of [
    null,
    [],
    {},
    { "bad.model": score },
    { panns: { at: score.at } },
    { panns: { ...score, mean: "0.2" } },
    { panns: { ...score, coverage: null } },
    { panns: { ...score, at: "yesterday" } },
    { panns: { ...score, at: "2026-02-30T09:46:57Z" } },
  ]) {
    assert.equal(
      (await vocal("PATCH", url, { vocal: "on", vocalScores })).status,
      400,
    );
  }
  const video = await read("v_a1");
  assert.equal(video.vocal, "unknown");
  assert.equal(video.vocalScores, undefined);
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
    const tooBig = await a.gzip("PUT", "/workers/storage/big", {
      value: "x".repeat(STORAGE_LIMITS.bytes),
    });
    assert.equal(tooBig.status, 413, "超过单份上限拒收");
    assert.equal(
      tooBig.body.code,
      "STORAGE_TOO_LARGE",
      "是存储上限，不是请求体上限（解压后按文本长度算）",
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

const karaoke = "BV1aa411c7mA";
const interview = "BV1dd411c7mD";
const collectionLink = "https://space.bilibili.com/101/lists/1?type=season";
const submissionReaders = {
  async video(bvid) {
    return {
      bvid,
      title: bvid === interview ? "乐队访谈" : "春日影 KTV",
      parts: [{ page: 1, cid: 101, duration: 240 }],
    };
  },
  async source() {
    return { items: [{ bvid: karaoke, title: "春日影 KTV" }], finished: true };
  },
};

function assertKeyForbidden(response) {
  assert.equal(response.status, 403, JSON.stringify(response.body));
  assert.equal(response.body.code, "KEY_FORBIDDEN");
}

test("收录 Key 能查看待入库资源、新建歌曲和挂歌，不能代为审核或编辑其他字段", async () => {
  const { db, issue, read, call } = await setup(submissionReaders);
  try {
    const { id, request } = await issue(["collect"]);
    const source = await request("POST", "/submissions/expand", {
      link: collectionLink,
    });
    assert.equal(source.status, 200);
    assert.deepEqual(
      source.body.items.map((item) => item.link),
      [karaoke],
    );
    const song = {
      id: "s_collect",
      title: "春日影",
      artists: ["MyGO!!!!!"],
      aliases: ["Haru Hikage"],
    };
    const created = await request("POST", "/songs", song);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const submittedInterview = await request("POST", "/submissions", {
      links: [interview],
    });
    assert.equal(submittedInterview.status, 200);
    const [pending] = submittedInterview.body.results;
    assert.equal(pending.status, "created");
    const full = await request("GET", "/library?all=1");
    assert.equal(full.status, 200);
    assert.equal(
      full.body.videos.find((video) => video.id === pending.id)?.status,
      "pending",
    );

    const catalog = await request("GET", "/library");
    assert.equal(catalog.status, 200);
    assert.ok(!catalog.body.videos.some((video) => video.id === pending.id));
    const saved = catalog.body.songs.find((item) => item.id === song.id);
    assert.deepEqual(saved.artists, song.artists);
    assert.deepEqual(saved.aliases, song.aliases);
    assertKeyForbidden(
      await request("POST", "/submissions", {
        links: [karaoke],
        reviewed: true,
      }),
    );
    const submitted = await request("POST", "/submissions", {
      links: [karaoke],
      songId: song.id,
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    const [item] = submitted.body.results;
    assert.equal(item.status, "created", JSON.stringify(item));
    assert.equal((await read(item.id)).status, "unreviewed");
    assert.equal(item.songId, song.id);
    const moved = await request("PATCH", "/videos/" + item.id, {
      songId: "s_one",
    });
    assert.equal(moved.status, 200);
    assert.equal((await read(item.id)).songId, "s_one");
    for (const [method, url, body] of [
      ["PATCH", "/videos/" + item.id, { status: "reviewed" }],
      ["PATCH", "/videos/" + item.id, { status: "rejected" }],
      ["PATCH", "/videos/" + item.id, { vocal: "off" }],
      ["DELETE", "/videos/" + item.id, {}],
      ["POST", "/songs", { title: "另一个版本", groupId: "group" }],
      ["PATCH", "/songs/" + song.id, { title: "改名" }],
    ])
      assertKeyForbidden(await request(method, url, body));
    for (const [entity, entityId, actions] of [
      ["song", song.id, ["create"]],
      ["video", item.id, ["create", "update"]],
    ]) {
      const audit = await call(
        "GET",
        "/audit?entity=" + entity + "&id=" + entityId,
      );
      assert.deepEqual(audit.body.map((row) => row.action).sort(), actions);
      assert.ok(audit.body.every((row) => row.actor === "key:" + id));
    }
  } finally {
    await db.end();
  }
});

test("审核 Key 能从全量曲库取到待入库资源并通过或排除，只能处理审核队列", async () => {
  const { db, call, issue, read } = await setup();
  try {
    const review = await issue(["review"]);
    const vocal = await issue(["vocal"]);
    assertKeyForbidden(await vocal.request("GET", "/library?all=1"));
    for (const { request } of [review, vocal]) {
      assertKeyForbidden(
        await request("POST", "/submissions", { links: [karaoke] }),
      );
      assertKeyForbidden(
        await request("POST", "/submissions/expand", { link: collectionLink }),
      );
    }
    for (const [id, status] of [
      ["v_a1", "pending"],
      ["v_a2", "unreviewed"],
    ]) {
      assert.equal(
        (await call("PATCH", "/videos/" + id, { status })).status,
        200,
      );
    }
    const publicCatalog = await review.request("GET", "/library");
    assert.ok(!publicCatalog.body.videos.some((item) => item.id === "v_a1"));
    const queue = await review.request("GET", "/library?all=1");
    assert.equal(queue.status, 200);
    assert.equal(
      queue.body.videos.find((item) => item.id === "v_a1").status,
      "pending",
    );
    const decision = await review.request("POST", "/changes", {
      changes: [
        { type: "video.update", id: "v_a1", data: { status: "reviewed" } },
        { type: "video.update", id: "v_a2", data: { status: "rejected" } },
      ],
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.body));
    assert.equal((await read("v_a1")).status, "reviewed");
    assert.equal((await read("v_a2")).status, "rejected");
    const history = await call("GET", "/audit?entity=video&id=v_a2");
    assert.ok(
      history.body.some(
        (row) =>
          row.actor === "key:" + review.id && row.after?.status === "rejected",
      ),
    );
    for (const [method, url, body] of [
      ["PATCH", "/videos/v_a1", { status: "pending" }],
      ["PATCH", "/videos/v_a2", { status: "reviewed" }],
      ["PATCH", "/videos/v_a1", { status: "rejected" }],
      ["PATCH", "/videos/v_a1", { songId: "s_one" }],
      ["DELETE", "/videos/v_a2", {}],
      ["POST", "/songs", { title: "新曲" }],
    ])
      assertKeyForbidden(await review.request(method, url, body));
  } finally {
    await db.end();
  }
});

test("审核 Key 能把待入库的转为未审核，转过去后进公开曲库和人声检测候选；已通过、已排除的不能改回未审核", async () => {
  const { db, call, issue, worker, read, video } = await setup();
  try {
    const review = await issue(["review"]);
    const vocal = await worker(["vocal"], []);
    const created = await call("POST", "/changes", {
      changes: [
        video("v_c1", { status: "pending" }),
        video("v_c2", { status: "reviewed" }),
        video("v_c3", { status: "rejected" }),
      ],
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const ids = async (request, url) =>
      (await request("GET", url)).body.videos.map((item) => item.id);
    assert.ok(!(await ids(review.request, "/library")).includes("v_c1"));

    const moved = await review.request("PATCH", "/videos/v_c1", {
      status: "unreviewed",
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await read("v_c1")).status, "unreviewed");
    assert.ok((await ids(review.request, "/library")).includes("v_c1"));
    assert.ok((await ids(vocal, "/workers/vocal/candidates")).includes("v_c1"));
    assert.equal(
      (
        await review.request("PATCH", "/videos/v_c1", {
          status: "unreviewed",
        })
      ).status,
      200,
      "重发同一个决定可以重试",
    );
    // 未审核的仍可通过或排除，但已通过、已排除的不能改回未审核
    for (const id of ["v_c2", "v_c3"]) {
      assertKeyForbidden(
        await review.request("PATCH", "/videos/" + id, {
          status: "unreviewed",
        }),
      );
      assert.notEqual((await read(id)).status, "unreviewed");
    }
    assertKeyForbidden(
      await review.request("PATCH", "/videos/v_c1", { status: "pending" }),
    );
    assert.equal(
      (await review.request("PATCH", "/videos/v_c1", { status: "reviewed" }))
        .status,
      200,
    );
  } finally {
    await db.end();
  }
});

test("整理曲库 Key 能任意改资源状态、改挂歌和人声、改已有歌曲并排除，删除和其他字段仍不行", async () => {
  const { db, call, issue, read, video } = await setup();
  try {
    const { id, request } = await issue(["curate"]);
    const created = await call("POST", "/changes", {
      changes: [
        { type: "song.create", id: "s_two", data: { title: "二" } },
        { type: "category.create", id: "c_one", data: { name: "企划" } },
        video("v_d1", { status: "reviewed", songId: "s_one" }),
        video("v_d2", { status: "rejected" }),
        video("v_d3", { status: "pending" }),
      ],
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const ok = async (method, url, body) => {
      const response = await request(method, url, body);
      assert.equal(
        response.status,
        method === "POST" ? 201 : 200,
        url + " " + JSON.stringify(response.body),
      );
      return response;
    };
    assert.equal((await request("GET", "/library?all=1")).status, 200);

    // 资源状态在四种之间任意改：误放行退回、打回待审核、排除的恢复
    for (const [vid, status] of [
      ["v_d1", "rejected"],
      ["v_d1", "unreviewed"],
      ["v_d1", "reviewed"],
      ["v_d2", "reviewed"],
      ["v_d2", "rejected"],
      ["v_d2", "unreviewed"],
      ["v_d3", "reviewed"],
      ["v_d3", "pending"],
    ]) {
      await ok("PATCH", "/videos/" + vid, { status });
      assert.equal((await read(vid)).status, status, vid + " → " + status);
    }
    // 改挂歌、清空挂歌、改人声（可和状态一起改）
    await ok("PATCH", "/videos/v_d1", { songId: "s_two" });
    assert.equal((await read("v_d1")).songId, "s_two");
    await ok("PATCH", "/videos/v_d1", { songId: null });
    assert.equal((await read("v_d1")).songId, null);
    await ok("PATCH", "/videos/v_d1", { vocal: "off", status: "unreviewed" });
    assert.deepEqual(
      [(await read("v_d1")).vocal, (await read("v_d1")).status],
      ["off", "unreviewed"],
    );
    // 已有歌曲：改曲名、演唱者、分类，排除再恢复；新建歌曲可带分组和分类
    await ok("PATCH", "/songs/s_one", {
      title: "一（改）",
      artists: ["歌手"],
      categoryIds: ["c_one"],
    });
    await ok("POST", "/songs", {
      id: "s_three",
      title: "三",
      groupId: "s_one",
    });
    await ok("PATCH", "/songs/s_two", { status: "excluded" });
    await ok("PATCH", "/songs/s_two", { status: "active" });
    const full = (await request("GET", "/library?all=1")).body;
    const one = full.songs.find((song) => song.id === "s_one");
    assert.deepEqual(
      [one.title, one.artists, one.categoryIds],
      ["一（改）", ["歌手"], ["c_one"]],
    );
    assert.equal(
      full.songs.find((song) => song.id === "s_two").status,
      "active",
    );
    // 写入记在这个 Key 名下
    const history = await call("GET", "/audit?entity=video&id=v_d2");
    assert.ok(history.body.some((row) => row.actor === "key:" + id));

    // 仍然不允许的
    for (const [method, url, body] of [
      ["DELETE", "/videos/v_d3", {}],
      ["DELETE", "/songs/s_three", {}],
      ["POST", "/categories", { name: "新分类" }],
      ["PATCH", "/categories/c_one", { name: "改名" }],
      ["DELETE", "/categories/c_one", {}],
      ["PATCH", "/videos/v_d1", { title: "改标题" }],
      ["PATCH", "/videos/v_d1", { partTitle: "改分 P" }],
      ["PATCH", "/videos/v_d1", { durationSec: 100 }],
      ["PATCH", "/videos/v_d1", { uploaderMid: 1 }],
      ["PATCH", "/videos/v_d1", { priority: 5 }],
      ["PATCH", "/videos/v_d1", { available: false }],
      ["PATCH", "/videos/v_d1", { note: "备注" }],
      ["PATCH", "/videos/v_d1", { keywords: ["live"] }],
      [
        "PATCH",
        "/videos/v_d1",
        {
          vocalScores: {
            "panns-mobilenetv2": { mean: 0.1, at: "2026-12-18T00:00:00Z" },
          },
        },
      ],
    ])
      assertKeyForbidden(await request(method, url, body));
    assert.ok((await read("v_d3")) !== undefined, "资源没有被删");
    assert.equal((await read("v_d1")).title, "歌 v_d1");
    await db.query(
      "INSERT INTO reports(video_id,kind,note,reporter) VALUES('v_d1','other','错','local')",
    );
    const resolve = await request("POST", "/reports/resolve", {
      ids: ["v_d1"],
    });
    assert.notEqual(resolve.status, 200, "不能处理报错");
    const open = await db.query(
      "SELECT count(*)::int AS n FROM reports WHERE video_id='v_d1' AND resolved_at IS NULL",
    );
    assert.equal(open.rows[0].n, 1);
  } finally {
    await db.end();
  }
});

test("同时有审核和整理曲库权限时按整理曲库放行；只有审核权限仍不能改已有审核决定", async () => {
  const { db, call, issue, read, video } = await setup();
  try {
    await call("POST", "/changes", {
      changes: [video("v_e1", { status: "reviewed" })],
    });
    const review = await issue(["review"]);
    assertKeyForbidden(
      await review.request("PATCH", "/videos/v_e1", { status: "rejected" }),
    );
    assert.equal((await read("v_e1")).status, "reviewed");
    const both = await issue(["review", "curate"]);
    assert.equal(
      (await both.request("PATCH", "/videos/v_e1", { status: "rejected" }))
        .status,
      200,
    );
    assert.equal((await read("v_e1")).status, "rejected");
  } finally {
    await db.end();
  }
});

test("同时拥有收录和审核权限时，只有显式传 reviewed: true 才直接收为已审核", async () => {
  const { db, issue, read } = await setup(submissionReaders);
  try {
    const { request } = await issue(["collect", "review"]);
    for (const [bvid, options, expected] of [
      [karaoke, {}, "unreviewed"],
      ["BV1bb411c7mB", { reviewed: false }, "unreviewed"],
      ["BV1cc411c7mC", { reviewed: true }, "reviewed"],
    ]) {
      const response = await request("POST", "/submissions", {
        links: [bvid],
        ...options,
      });
      assert.equal(response.status, 200);
      const [item] = response.body.results;
      assert.equal(item.status, "created", JSON.stringify(item));
      assert.equal((await read(item.id)).status, expected);
    }
  } finally {
    await db.end();
  }
});
