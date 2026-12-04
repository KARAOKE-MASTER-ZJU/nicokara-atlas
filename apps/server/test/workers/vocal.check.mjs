// 人声检测的行为检查：本站挑资源建任务 → 有人声权限的工作程序领走 → 交分数 → 本站判定并改标签。
// 数据库用 PGlite，只看接口结果与读回的曲库。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { requestVocalJob } from "../../dist/modules/vocal/service.js";
import { vocalPolicy } from "@atlas/shared/rules/vocal";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

// 分数按阈值取：明确有人声、明确没有、两者之间；调阈值不用改这里
const ON = (vocalPolicy.onThreshold + 1) / 2;
const OFF = vocalPolicy.offThreshold / 2;
const UNSURE = (vocalPolicy.offThreshold + vocalPolicy.onThreshold) / 2;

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
      video("v_a3", ["vocal-unmarked"]),
      video("v_a4", ["vocal-unmarked"], { review: "rejected" }),
      video("v_a5", ["vocal-unmarked"], { durationSec: 3600 }),
    ],
  });
  const tags = async (id) =>
    (await call("GET", "/library?all=1")).body.videos
      .find((v) => v.id === id)
      .tagIds.sort();
  return { db, call, worker, tags };
}

test("Key 按权限范围领任务、交结果：只做企划导入的 Key 领不到也交不了人声结果，反过来也一样", async () => {
  const { db, call, worker } = await setup();
  try {
    assert.equal(
      (await call("POST", "/keys", { name: "x", scopes: ["vocal", "坏"] }))
        .status,
      400,
    );
    const importer = await worker(["import"], ["vocal", "import:lovelive"]);
    const vocal = await worker(["vocal"], ["vocal", "import:lovelive"]);
    const listed = (await call("GET", "/workers")).body;
    assert.deepEqual(
      listed.map((w) => [w.scopes, w.capabilities]),
      [
        [["import"], ["import:lovelive"]],
        [["vocal"], ["vocal"]],
      ],
      "心跳里报了也只登记允许的种类",
    );
    await call("POST", "/workers/jobs", { kind: "import:lovelive" });
    assert.equal(
      (await vocal("POST", "/workers/jobs/claim", {})).status,
      204,
      "人声 Key 领不到导入任务",
    );
    assert.equal(
      (
        await vocal("POST", "/import/catalogs", {
          source: "lovelive",
          songs: [],
        })
      ).status,
      403,
    );
    assert.ok(await requestVocalJob(db));
    const job = (await importer("POST", "/workers/jobs/claim", {})).body;
    assert.equal(job.kind, "import:lovelive", "导入 Key 只领到导入任务");
    assert.equal(
      (await importer("POST", "/vocal/results", { jobId: job.id, results: [] }))
        .status,
      403,
    );
  } finally {
    await db.end();
  }
});

test("没有在线的人声工作程序时不建任务；任务只带未标注、可用、没排除、时长正常、没检测过的资源", async () => {
  const { db, worker } = await setup();
  try {
    assert.equal(await requestVocalJob(db), null, "没有工作程序在线");
    await worker(["vocal"], ["vocal"]);
    const job = await requestVocalJob(db);
    assert.deepEqual(
      job.params.videos.map((v) => v.id),
      ["v_a1", "v_a3"],
    );
    assert.equal(
      job.params.videos[0].url,
      "https://www.bilibili.com/video/BV1a1411c7mA/",
    );
    assert.equal(await requestVocalJob(db), null, "已有任务在排队就不再建");
  } finally {
    await db.end();
  }
});

test("交回分数后本站判定：把「未标注Vocal」换成 On / Off；人在此期间改过的不动；拿不准的留着，检测过的不再排进任务", async () => {
  const { db, call, worker, tags } = await setup();
  try {
    const vocal = await worker(["vocal"], ["vocal"]);
    await requestVocalJob(db);
    const job = (await vocal("POST", "/workers/jobs/claim", {})).body;
    assert.equal(job.kind, "vocal");
    // 检测途中，人把 v_a3 手动标成了 Off
    const current = (await call("GET", "/library?all=1")).body.videos.find(
      (v) => v.id === "v_a3",
    );
    await call("PATCH", "/videos/v_a3", {
      expected: current.updatedAt,
      tagIds: ["off"],
    });
    const posted = await vocal("POST", "/vocal/results", {
      jobId: job.id,
      results: [
        { videoId: "v_a1", mean: ON, coverage: 0.9, durationSec: 240 },
        { videoId: "v_a3", mean: ON, coverage: 0.9, durationSec: 240 },
        { videoId: "v_a5", mean: OFF, coverage: 0 },
      ],
    });
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    assert.deepEqual(
      posted.body.outcomes.map((o) => [o.videoId, o.outcome]),
      [
        ["v_a1", "on"],
        ["v_a3", "skipped"],
        ["v_a5", "skipped"],
      ],
      "不在这个任务里的资源不收",
    );
    assert.deepEqual(await tags("v_a1"), ["on"]);
    assert.deepEqual(await tags("v_a3"), ["off"], "以人为准");
    assert.deepEqual(await tags("v_a5"), ["vocal-unmarked"]);
    await vocal("PATCH", "/workers/jobs/" + job.id, { status: "done" });
    assert.equal(await requestVocalJob(db), null, "都检测过了");

    // 拿不准的：留着未标注，也不再排进任务
    await call("POST", "/changes", {
      changes: [
        {
          type: "video.create",
          id: "v_b1",
          data: {
            bvid: "BV1b1411c7mA",
            title: "灰区",
            durationSec: 200,
            tagIds: ["vocal-unmarked"],
          },
        },
      ],
    });
    const next = await requestVocalJob(db);
    const claimed = (await vocal("POST", "/workers/jobs/claim", {})).body;
    assert.equal(claimed.id, next.id);
    const gray = await vocal("POST", "/vocal/results", {
      jobId: claimed.id,
      results: [{ videoId: "v_b1", mean: UNSURE, coverage: 0.5 }],
    });
    assert.deepEqual(gray.body.outcomes, [
      { videoId: "v_b1", outcome: "review" },
    ]);
    assert.deepEqual(await tags("v_b1"), ["vocal-unmarked"]);
    await vocal("PATCH", "/workers/jobs/" + claimed.id, { status: "done" });
    assert.equal(await requestVocalJob(db), null);
  } finally {
    await db.end();
  }
});

test("下载或推理失败的不改标签，过一天再排进任务；实际音频时长异常的，分数再高也不自动打标签", async () => {
  const { db, worker, tags } = await setup();
  try {
    const vocal = await worker(["vocal"], ["vocal"]);
    await requestVocalJob(db);
    const job = (await vocal("POST", "/workers/jobs/claim", {})).body;
    const posted = await vocal("POST", "/vocal/results", {
      jobId: job.id,
      results: [
        { videoId: "v_a1", error: "下载失败" },
        // 收录时记的时长正常，下下来才发现是几十分钟的合集
        {
          videoId: "v_a3",
          mean: ON,
          coverage: 0.9,
          durationSec: vocalPolicy.maxDuration + 600,
        },
      ],
    });
    assert.deepEqual(
      posted.body.outcomes.map((o) => [o.videoId, o.outcome]),
      [
        ["v_a1", "failed"],
        ["v_a3", "review"],
      ],
    );
    assert.deepEqual(await tags("v_a1"), ["vocal-unmarked"], "失败不当成 Off");
    assert.deepEqual(await tags("v_a3"), ["vocal-unmarked"]);
    await vocal("PATCH", "/workers/jobs/" + job.id, { status: "done" });
    assert.equal(await requestVocalJob(db), null, "刚失败的不马上重试");

    await db.query(
      "UPDATE vocal_checks SET checked_at=now()-interval '25 hours'",
    );
    const retry = await requestVocalJob(db);
    assert.deepEqual(
      retry.params.videos.map((v) => v.id),
      ["v_a1"],
      "失败的过一天再试；时长异常的留给人，不再排",
    );
  } finally {
    await db.end();
  }
});
