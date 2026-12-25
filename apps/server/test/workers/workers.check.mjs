// API Key 与外部工作程序协议的行为检查：数据库用 PGlite，只看接口结果与状态页。
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { closeInterruptedRuns } from "../../dist/modules/status/runs.js";
import { forgetSiteStatus } from "../../dist/modules/status/service.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup() {
  const db = await openTestDatabase();
  for (const [name, role, token] of [
    ["admin", "admin", "admin-token"],
    ["member", "user", "member-token"],
  ]) {
    const id = randomUUID();
    await db.query("INSERT INTO profiles(id,username,role) VALUES($1,$2,$3)", [
      id,
      name,
      role,
    ]);
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(token), id],
    );
  }
  const api = createTestApp(db, { readers: {} });
  const call = async (method, url, body, token = "admin-token") => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : null,
    };
  };
  const status = async () => {
    forgetSiteStatus();
    return (await call("GET", "/status", undefined, null)).body;
  };
  return { db, call, status };
}

/** 管理员添加一个工作程序（生成它的 API Key），工作程序用这个 Key 发心跳 */
async function worker(
  call,
  capabilities = ["import:lovelive"],
  name = "服务器",
) {
  const created = await call("POST", "/keys", { name, scopes: ["import"] });
  assert.equal(created.status, 201);
  const token = created.body.token;
  const as = (method, url, body) => call(method, url, body, token);
  assert.equal(
    (await as("POST", "/workers/heartbeat", { version: "0.1.0", capabilities }))
      .status,
    200,
  );
  return { token, key: created.body, as };
}

test("一个 API Key 就是一个工作程序：添加后未连接，发过心跳在线；吊销后立即失效并从列表消失", async () => {
  const { db, call } = await setup();
  try {
    assert.equal(
      (await call("POST", "/keys", { name: "x" }, "member-token")).status,
      403,
    );
    assert.equal(
      (await call("POST", "/keys", { name: "没选权限" })).status,
      400,
      "不选权限不会默认给任何权限",
    );
    const created = await call("POST", "/keys", {
      name: "家里的 NAS",
      scopes: ["import"],
    });
    assert.match(created.body.token, /^atk_/);
    let [listed] = (await call("GET", "/workers")).body;
    assert.equal(listed.name, "家里的 NAS");
    assert.equal(listed.lastSeenAt, null, "还没连接过");
    assert.equal(listed.online, false);
    assert.equal(listed.token, undefined, "列表里没有明文");

    const token = created.body.token;
    await call(
      "POST",
      "/workers/heartbeat",
      { version: "0.2.0", capabilities: ["import:imas", "坏 种类"] },
      token,
    );
    [listed] = (await call("GET", "/workers")).body;
    assert.equal(listed.online, true);
    assert.equal(listed.version, "0.2.0");
    assert.deepEqual(listed.capabilities, ["import:imas"]);

    await call("DELETE", "/keys/" + created.body.id, {});
    assert.deepEqual((await call("GET", "/workers")).body, []);
    assert.equal(
      (await call("POST", "/workers/heartbeat", {}, token)).status,
      401,
    );
    assert.equal(
      (await call("GET", "/workers", undefined, "atk_forged")).status,
      401,
    );
  } finally {
    await db.end();
  }
});

test("只有在线的人声检测程序出现在公开状态里，每个程序只显示最新进度", async (t) => {
  const { db, call, status } = await setup();
  t.after(() => db.end());
  const { body: key } = await call("POST", "/keys", {
    name: "人声检测",
    scopes: ["vocal"],
  });
  const beat = (vocal) =>
    call("POST", "/workers/heartbeat", { vocal }, key.token);
  const progress = {
    state: "running",
    startedAt: "2026-12-01T08:00:00.000Z",
    total: 20,
    on: 4,
    off: 3,
    undecided: 2,
    failed: 1,
  };
  const other = await worker(call);
  assert.equal(
    (await other.as("POST", "/workers/heartbeat", { vocal: progress })).status,
    403,
  );
  assert.deepEqual((await status()).vocalWorkers, []);
  assert.equal((await beat(progress)).status, 200);
  const [running] = (await status()).vocalWorkers;
  assert.ok(running.lastSeenAt);
  assert.deepEqual(running, {
    ...progress,
    done: 10,
    lastSeenAt: running.lastSeenAt,
  });
  const model = "kim-vocal-2";
  assert.equal((await beat({ ...progress, model })).status, 200);
  for (const invalid of [null, 7, "", "Kim", "kim_vocal", "a".repeat(41)]) {
    assert.equal((await beat({ ...progress, model: invalid })).status, 400);
  }
  assert.equal((await status()).vocalWorkers[0].model, model);
  await beat({ ...progress, state: "paused", on: 5 });
  const paused = (await status()).vocalWorkers;
  assert.equal(paused.length, 1);
  assert.equal(paused[0].state, "paused");
  assert.equal("model" in paused[0], false);
  assert.equal(paused[0].done, 11);
  await db.query(
    "UPDATE api_keys SET last_seen_at=now()-interval '4 minutes' WHERE id=$1",
    [key.id],
  );
  assert.deepEqual((await status()).vocalWorkers, []);
  await beat({ ...progress, state: "idle", on: 14 });
  assert.equal((await status()).vocalWorkers[0].state, "idle");
  await call("DELETE", "/keys/" + key.id, {});
  assert.deepEqual((await status()).vocalWorkers, []);
});

test("工作程序领到任务、报进度、报结束；进度和结果出现在状态页", async () => {
  const { db, call, status } = await setup();
  try {
    const { as } = await worker(call);
    assert.equal(
      (await as("POST", "/workers/jobs/claim", {})).status,
      204,
      "没有任务",
    );
    const requested = await call("POST", "/workers/jobs", {
      kind: "import:lovelive",
      label: "采集 LoveLive!",
    });
    assert.equal(requested.status, 201);
    const again = await call("POST", "/workers/jobs", {
      kind: "import:lovelive",
    });
    assert.equal(again.status, 200, "同种类已在排队，不重复建");
    assert.equal(again.body.id, requested.body.id);

    const claimed = await as("POST", "/workers/jobs/claim", {});
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.kind, "import:lovelive");
    await as("PATCH", "/workers/jobs/" + claimed.body.id, {
      progress: { done: 40, total: 120 },
    });
    const [running] = (await status()).running;
    assert.equal(running.kind, "job");
    assert.equal(running.label, "采集 LoveLive!");
    assert.deepEqual(running.progress, { done: 40, total: 120 });

    const other = await worker(call, ["import:lovelive"], "另一台");
    const stranger = await other.as(
      "PATCH",
      "/workers/jobs/" + claimed.body.id,
      { status: "done" },
    );
    assert.equal(stranger.status, 409, "别的工作程序不能替它报结束");
    assert.equal(
      (
        await call("PATCH", "/workers/jobs/" + claimed.body.id, {
          status: "done",
        })
      ).status,
      403,
      "管理员登录也不能冒充工作程序",
    );

    const finished = await as("PATCH", "/workers/jobs/" + claimed.body.id, {
      status: "failed",
      error: "llfans 返回 503",
      progress: { done: 40, total: 120 },
    });
    assert.equal(finished.body.status, "failed");
    const current = await status();
    assert.deepEqual(current.running, []);
    assert.equal(current.recent[0].error, "", "访客只看到失败");
  } finally {
    await db.end();
  }
});

test("只领自己报过的种类；没发心跳不能领；普通账号不能用", async () => {
  const { db, call } = await setup();
  try {
    const { as } = await worker(call, ["import:bandori"]);
    await call("POST", "/workers/jobs", { kind: "import:lovelive" });
    assert.equal((await as("POST", "/workers/jobs/claim", {})).status, 204);
    const silent = (
      await call("POST", "/keys", { name: "没心跳", scopes: ["import"] })
    ).body.token;
    assert.equal(
      (await call("POST", "/workers/jobs/claim", {}, silent)).status,
      409,
    );
    assert.equal(
      (
        await call(
          "POST",
          "/workers/heartbeat",
          { capabilities: [] },
          "member-token",
        )
      ).status,
      403,
    );
  } finally {
    await db.end();
  }
});

test("领走后太久没有进度算中断：记录失败，任务回到队列让别人领；服务重启不影响它", async () => {
  const { db, call, status } = await setup();
  try {
    const { as } = await worker(call);
    await call("POST", "/workers/jobs", { kind: "import:lovelive" });
    const first = await as("POST", "/workers/jobs/claim", {});
    await closeInterruptedRuns(db);
    assert.equal((await status()).running.length, 1, "本站重启不结束外部任务");

    await db.query(
      "UPDATE worker_jobs SET heartbeat_at=now()-interval '11 minutes'",
    );
    const second = await as("POST", "/workers/jobs/claim", {});
    assert.equal(second.body.id, first.body.id, "同一个任务重新领");
    assert.equal(second.body.attempts, 2);
    const lost = await as("PATCH", "/workers/jobs/" + first.body.id, {
      progress: { done: 1 },
    });
    assert.equal(lost.status, 200, "重新领到的还是它，可以继续报");
    const current = await status();
    assert.equal(current.running.length, 1);
    assert.equal(
      current.recent.find((run) => run.kind === "job").status,
      "failed",
    );
  } finally {
    await db.end();
  }
});

test("管理员取消排队中的任务：不会再被领走，马上可以重新请求；普通账号和工作程序不能取消", async (t) => {
  const { db, call } = await setup();
  t.after(() => db.end());
  const { as } = await worker(call);
  const request = () => call("POST", "/import/sources/lovelive/run", {});
  const { body: job } = await request();
  const source = async () =>
    (await call("GET", "/import/sources")).body.find(
      (item) => item.id === "lovelive",
    );
  const { lastRequestedAt } = await source();
  const stop = "/workers/jobs/" + job.id + "/stop";
  assert.equal((await call("POST", stop, {}, "member-token")).status, 403);
  assert.equal((await as("POST", stop, {})).status, 403);

  const stopped = await call("POST", stop, {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.status, "stopped");
  assert.equal(stopped.body.error, null);
  assert.equal((await as("POST", "/workers/jobs/claim", {})).status, 204);
  assert.equal((await source()).lastRequestedAt, lastRequestedAt);

  const { body: next } = await request();
  assert.notEqual(next.id, job.id);
  assert.equal((await as("POST", "/workers/jobs/claim", {})).body.id, next.id);
  assert.equal((await call("POST", "/workers/jobs/999/stop", {})).status, 404);
});

test("取消进行中的任务：不算失败也不重新排队，之后的汇报和目录都不收；已结束的任务不受影响", async (t) => {
  const { db, call, status } = await setup();
  t.after(() => db.end());
  const { as } = await worker(call);
  await call("POST", "/workers/jobs", { kind: "import:lovelive" });
  const { body: job } = await as("POST", "/workers/jobs/claim", {});
  const url = "/workers/jobs/" + job.id;
  await as("PATCH", url, { progress: { done: 1, total: 9 } });
  assert.equal((await call("POST", url + "/stop", {})).body.status, "stopped");

  for (const report of [
    { progress: { done: 2, total: 9 } },
    { status: "failed", error: "连接中断" },
    { status: "done" },
  ]) {
    const lost = await as("PATCH", url, report);
    assert.equal(lost.status, 409);
    assert.equal(lost.body.code, "JOB_LOST");
  }
  const catalog = {
    source: "lovelive",
    songs: [
      {
        ref: "llfans:song:1",
        group: null,
        title: "曲",
        artists: [],
        aliases: [],
        categories: [["LoveLive!"]],
        note: "",
      },
    ],
  };
  const refused = await as("POST", "/import/catalogs", {
    ...catalog,
    jobId: job.id,
  });
  assert.equal(refused.body.code, "JOB_LOST");
  const latest = (await call("GET", "/import/sources")).body.find(
    (item) => item.id === "lovelive",
  ).latest;
  assert.equal(latest, null);

  await db.query("UPDATE worker_jobs SET heartbeat_at=now()-interval '1 day'");
  assert.equal((await as("POST", "/workers/jobs/claim", {})).status, 204);
  const [listed] = (await call("GET", "/workers/jobs")).body;
  assert.equal(listed.status, "stopped");
  assert.equal(listed.error, null);
  const current = await status();
  assert.deepEqual(current.running, []);
  assert.equal(current.recent[0].status, "stopped");

  await call("POST", "/workers/jobs", { kind: "import:lovelive" });
  const { body: finished } = await as("POST", "/workers/jobs/claim", {});
  await as("PATCH", "/workers/jobs/" + finished.id, { status: "done" });
  const late = await call("POST", `/workers/jobs/${finished.id}/stop`, {});
  assert.equal(late.status, 200);
  assert.equal(late.body.status, "done");
});
