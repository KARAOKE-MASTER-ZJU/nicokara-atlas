// 导入程序的领取循环和端到端检查，不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { tokenHash } from "../../server/dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../tests/helpers/database.mjs";
import { createAtlas } from "../src/atlas.ts";
import { runWorker } from "../src/worker.ts";

async function site() {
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
  const app = createTestApp(db, { readers: {} });
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  const admin = async (method, path, body) => {
    const response = await fetch(url + "/api" + path, {
      method,
      headers: {
        Authorization: "Bearer admin-token",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return response.status === 204 ? null : response.json();
  };
  const { token } = await admin("POST", "/keys", {
    name: "导入程序",
    scopes: ["import"],
  });
  return {
    url,
    token,
    admin,
    async close() {
      await app.close();
      await db.end();
    },
  };
}

const song = (n) => ({
  ref: "llfans:song:" + n + ":artist:1",
  group: "llfans:song:" + n,
  title: "曲" + n,
  artists: ["组合"],
  aliases: [],
  categories: [["LoveLive!"]],
  note: "",
});
const until = async (check) => {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("等待超时");
};

test("导入程序领到「立即采集」的任务，交目录并报结束；预览里列出新歌", async () => {
  const s = await site();
  const stop = new AbortController();
  const logs = [];
  try {
    const collector = {
      source: "lovelive",
      name: "LoveLive!",
      async collect(_http, onProgress) {
        onProgress({ done: 2, total: 2 });
        return {
          source: "lovelive",
          songs: [song(1), song(2)],
          artists: [{ name: "唐 可可", aliases: ["Liyuu"] }],
          reviews: [{ ...song(3), kind: "no_vocal_version" }],
          failures: [],
        };
      },
    };
    const running = runWorker({
      atlas: createAtlas({ url: s.url, key: s.token }),
      collectors: [collector],
      http: {},
      signal: stop.signal,
      retryMs: 50,
      log: (message) => logs.push(message),
    });
    const [worker] = await until(async () => {
      const list = await s.admin("GET", "/workers");
      return list[0]?.online && list;
    });
    assert.deepEqual(worker.capabilities, ["import:lovelive"]);
    assert.equal(worker.online, true);

    await s.admin("POST", "/import/sources/lovelive/run", {});
    const source = await until(async () => {
      const [lovelive] = (await s.admin("GET", "/import/sources")).filter(
        (item) => item.id === "lovelive",
      );
      return lovelive.latest && lovelive;
    });
    assert.equal(source.latest.newSongs, 2);
    assert.equal(source.latest.reviews, 1);
    assert.equal(source.latest.status, "pending");
    const [job] = await until(async () => {
      const jobs = await s.admin("GET", "/workers/jobs");
      return jobs[0]?.status === "done" && jobs;
    });
    assert.equal(job.kind, "import:lovelive");
    assert.deepEqual(
      (await s.admin("GET", "/library")).artists.map(({ name, aliases }) => ({
        name,
        aliases,
      })),
      [{ name: "唐 可可", aliases: ["Liyuu"] }],
      "目录里的演唱者交到本站",
    );
    assert.ok(logs.some((line) => line.includes("新歌 2 首")));
    stop.abort();
    await running;
  } finally {
    stop.abort();
    await s.close();
  }
});

test("采集出错时任务报失败，导入程序继续等下一个任务", async () => {
  const s = await site();
  const stop = new AbortController();
  try {
    const collector = {
      source: "lovelive",
      name: "LoveLive!",
      async collect() {
        throw new Error("被拦截：HTTP 403");
      },
    };
    const running = runWorker({
      atlas: createAtlas({ url: s.url, key: s.token }),
      collectors: [collector],
      http: {},
      signal: stop.signal,
      retryMs: 50,
      log: () => {},
    });
    await until(async () => (await s.admin("GET", "/workers"))[0]?.online);
    await s.admin("POST", "/import/sources/lovelive/run", {});
    const [job] = await until(async () => {
      const jobs = await s.admin("GET", "/workers/jobs");
      return jobs[0]?.status === "failed" && jobs;
    });
    assert.equal(job.error, "被拦截：HTTP 403");
    stop.abort();
    await running;
  } finally {
    stop.abort();
    await s.close();
  }
});

test("采集中的任务被取消：导入程序停下、不交目录，接着做下一个任务", async () => {
  const s = await site();
  const stop = new AbortController();
  const logs = [];
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  let collected = false;
  try {
    const running = runWorker({
      atlas: createAtlas({ url: s.url, key: s.token }),
      collectors: [
        {
          source: "lovelive",
          name: "LoveLive!",
          async collect(_http, onProgress) {
            started.resolve();
            await cancelled.promise;
            for (let done = 1; done <= 100; done++) {
              onProgress({ done, total: 100 });
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            collected = true;
            return { source: "lovelive", songs: [song(1)] };
          },
        },
        {
          source: "bandori",
          name: "BanG Dream!",
          collect: async () => ({ source: "bandori", songs: [song(2)] }),
        },
      ],
      http: {},
      signal: stop.signal,
      retryMs: 50,
      log: (message) => logs.push(message),
    });
    await s.admin("POST", "/import/sources/lovelive/run", {});
    await started.promise;
    await s.admin("POST", "/import/sources/bandori/run", {});
    const [job] = (await s.admin("GET", "/workers/jobs")).filter(
      (item) => item.kind === "import:lovelive",
    );
    await s.admin("POST", `/workers/jobs/${job.id}/stop`, {});
    cancelled.resolve();
    const sources = await until(async () => {
      const list = await s.admin("GET", "/import/sources");
      return list.find((item) => item.id === "bandori").latest && list;
    });
    assert.equal(collected, false, "没有采完就停下");
    assert.equal(sources.find((item) => item.id === "lovelive").latest, null);
    assert.ok(
      logs.some((line) => line.includes(job.label) && line.includes("取消")),
    );
    assert.ok(!logs.some((line) => line.includes("失败")));
    stop.abort();
    await running;
  } finally {
    cancelled.resolve();
    stop.abort();
    await s.close();
  }
});

test("空队列按间隔重新领取，等待期间停止会立即退出", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stop = new AbortController();
  const replies = [];
  const interval = 50;
  let stopped = false;
  const running = runWorker({
    atlas: {
      heartbeat: async () => {},
      claim: () => new Promise((resolve) => replies.push(resolve)),
    },
    collectors: [],
    http: {},
    signal: stop.signal,
    retryMs: interval,
    log: () => {},
  }).then(() => {
    stopped = true;
  });
  try {
    await setImmediate();
    assert.equal(replies.length, 1);
    replies[0](null);
    await setImmediate();
    t.mock.timers.tick(interval - 1);
    await setImmediate();
    assert.equal(replies.length, 1);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(replies.length, 2);
    replies[1](null);
    await setImmediate();
    stop.abort();
    await setImmediate();
    assert.equal(stopped, true);
    assert.equal(replies.length, 2);
  } finally {
    stop.abort();
    replies.at(-1)?.(null);
    t.mock.timers.tick(interval);
    await running;
  }
});
