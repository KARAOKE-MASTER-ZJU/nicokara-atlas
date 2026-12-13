import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveSearchPolicy, BilibiliRequestPolicy } from "@atlas/bilibili";
import { restoreSearchPolicy } from "../../dist/infra/bilibili/storage.js";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

function clock(time = 1000) {
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
    sleep: async (ms) => {
      time += ms;
    },
  };
}

const refusal = Object.assign(new Error("upstream refused"), {
  searchRejected: true,
});
const rejected = () => {
  throw refusal;
};

test("同一路径按到达顺序发送，上个请求完成后间隔 1 到 2 秒", async () => {
  const timing = clock(0);
  const random = [0, 0.99999];
  const policy = new AdaptiveSearchPolicy({
    ...timing,
    random: () => random.shift(),
  });
  const first = Promise.withResolvers();
  const starts = [];
  const request = (id) =>
    policy.run(async () => {
      starts.push([id, timing.now()]);
      if (id === 1) await first.promise;
      timing.advance(300);
    });
  const done = Promise.all([request(1), request(2), request(3)]);
  assert.deepEqual(starts, [[1, 0]]);
  first.resolve();
  await done;
  assert.deepEqual(starts, [
    [1, 0],
    [2, 1300],
    [3, 3600],
  ]);
});

test("连续被拒时暂停从 10 秒翻倍，最多 5 分钟，到期前返回剩余时间", async () => {
  const timing = clock();
  const policy = new AdaptiveSearchPolicy(timing);
  for (const seconds of [10, 20, 40, 80, 160, 300, 300]) {
    await assert.rejects(policy.run(rejected), (error) => error === refusal);
    const remaining =
      seconds < 60 ? seconds + " 秒" : Math.ceil(seconds / 60) + " 分钟";
    const blocked = () =>
      policy.run(assert.fail, undefined, { label: "视频详情" });
    await assert.rejects(blocked(), {
      message: `视频详情暂时受限：B 站刚拦截过这类请求，约 ${remaining}后再试`,
      code: "BILIBILI_REQUEST_REJECTED",
      retryable: true,
      searchRejected: true,
    });
    timing.advance(seconds * 1000 - 1);
    await assert.rejects(blocked(), /约 1 秒后再试/);
    timing.advance(1);
  }
});

test("普通读取失败保持上次退避，成功后下一次被拒从 10 秒开始", async () => {
  const timing = clock();
  const policy = new AdaptiveSearchPolicy(timing);
  await assert.rejects(policy.run(rejected), (error) => error === refusal);
  timing.advance(10_000);
  await assert.rejects(
    policy.run(() => {
      throw new Error("HTTP 503");
    }),
    /503/,
  );
  await assert.rejects(policy.run(rejected), (error) => error === refusal);
  await assert.rejects(policy.run(assert.fail), /20 秒/);
  timing.advance(20_000);
  await policy.run(() => "success");
  await assert.rejects(policy.run(rejected), (error) => error === refusal);
  await assert.rejects(policy.run(assert.fail), /10 秒/);
});

test("收到拦截即通知已排队和新来的请求，本地拦下的请求不记入退避", async () => {
  const timing = clock();
  const response = Promise.withResolvers();
  const saved = Promise.withResolvers();
  const policy = new AdaptiveSearchPolicy({
    ...timing,
    save: () => saved.promise,
  });
  const active = assert.rejects(
    policy.run(() => response.promise),
    (error) => error === refusal,
  );
  const queued = assert.rejects(
    policy.run(assert.fail, undefined, { label: "来源" }),
    /来源暂时受限.*10 秒/,
  );
  response.reject(refusal);
  await queued;
  timing.advance(3000);
  await assert.rejects(
    policy.run(assert.fail, undefined, { label: "来源" }),
    /来源暂时受限.*7 秒/,
  );
  saved.resolve();
  await active;
  timing.advance(7000);
  await assert.rejects(policy.run(rejected), (error) => error === refusal);
  await assert.rejects(policy.run(assert.fail), /20 秒/);
});

test("取消正在等请求间隔的调用，不发请求也不改变下一次的节奏", async () => {
  const timing = clock();
  const controller = new AbortController();
  const policy = new AdaptiveSearchPolicy({
    ...timing,
    sleep: async (_, signal) => {
      controller.abort();
      signal.throwIfAborted();
    },
  });
  await policy.run(() => true);
  const state = policy.snapshot();
  await assert.rejects(policy.run(assert.fail, controller.signal), {
    name: "AbortError",
  });
  assert.deepEqual(policy.snapshot(), state);
});

test("重启后继续各路径的暂停和请求间隔，旧格式的记录按首次使用处理", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  const timing = clock();
  const start = async () =>
    new BilibiliRequestPolicy({
      ...timing,
      random: () => 0,
      ...(await restoreSearchPolicy(db)),
    });
  const list = "https://upstream.example/list?page=1";
  const next = "https://upstream.example/list?page=2";
  const card = "https://upstream.example/card";
  const legacy = "https://upstream.example/old";
  await db.query("INSERT INTO search_runtime_state(id,data) VALUES($1,$2)", [
    "upstream.example/old",
    JSON.stringify({ tier: 4, cooldownUntil: 200000, lastFinishedAt: 90000 }),
  ]);
  const before = await start();
  await before.run(() => true, undefined, card);
  await assert.rejects(
    before.run(rejected, undefined, list),
    (error) => error === refusal,
  );

  const after = await start();
  assert.equal(await after.run(timing.now, undefined, legacy), 1000);
  await assert.rejects(after.run(assert.fail, undefined, next), /10 秒/);
  assert.equal(await after.run(timing.now, undefined, card), 2000);
  timing.advance(9000);
  await assert.rejects(
    after.run(rejected, undefined, list),
    (error) => error === refusal,
  );
  await assert.rejects(after.run(assert.fail, undefined, next), /20 秒/);
});
