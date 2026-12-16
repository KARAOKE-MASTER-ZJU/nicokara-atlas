import test from "node:test";
import assert from "node:assert/strict";
import {
  ago,
  clock,
  duration,
  runAnchor,
  runSummary,
  runTitle,
} from "../src/domain/status/format.ts";

const run = (kind, progress, extra = {}) => ({
  id: "1",
  kind,
  label: "字幕组甲",
  status: "done",
  progress,
  videoCount: 0,
  error: null,
  startedAt: "",
  updatedAt: "",
  finishedAt: null,
  ...extra,
});

test("状态页的时间：今天只写时分，相邻的写昨天 / 明天，再远写日期", () => {
  const now = new Date(2026, 11, 3, 20, 0).getTime();
  const at = (d, h, m) => new Date(2026, 11, d, h, m).toISOString();
  assert.equal(clock(at(3, 9, 5), now), "09:05");
  assert.equal(clock(at(4, 0, 30), now), "明天 00:30");
  assert.equal(clock(at(2, 23, 0), now), "昨天 23:00");
  assert.equal(clock(at(1, 8, 0), now), "12月1日 08:00");
  assert.equal(ago(at(3, 19, 59), now), "1 分钟前");
  assert.equal(ago(at(1, 20, 0), now), "2 天前");
  assert.equal(duration(at(3, 17, 0), now), "3 小时");
});

test("最近动态的标题与结果：为 0 的次要数字不写；进行中任务的进度写在右上角", () => {
  assert.equal(
    runSummary(
      run(
        "subscription",
        { pages: 3, created: 1, known: 4 },
        { status: "running" },
      ),
    ),
    "新获取 1 · 已在库 4",
  );
  assert.equal(
    runSummary(run("subscription", { created: 161, reviewing: 40, known: 28 })),
    "新获取 161 · 新收录 40 · 已在库 28",
  );
  assert.equal(
    runSummary(run("subscription", { created: 2, reviewing: 0, known: 1 })),
    "新获取 2 · 新收录 0 · 已在库 1",
  );
  assert.equal(
    runSummary(
      run("availability", { due: 6, processed: 6, changed: 1, unknown: 0 }),
    ),
    "已查 6 / 6 个视频 · 状态变化 1",
  );
  assert.equal(
    runSummary(
      run("availability", {
        due: 3,
        processed: 3,
        changed: 0,
        created: 2,
        reviewing: 1,
      }),
    ),
    "已查 3 / 3 个视频 · 新获取 2 · 新收录 1",
  );
  assert.equal(
    runSummary(
      run("submission", {
        created: 3,
        reviewing: 2,
        known: 0,
        excluded: 1,
        failed: 0,
      }),
    ),
    "新获取 3 · 新收录 2 · 已排除 1",
  );
  assert.equal(runTitle(run("subscription", {})), "订阅「字幕组甲」");
  assert.equal(runTitle(run("submission", {}, { label: null })), "手动添加");
  assert.equal(runTitle(run("submission", {}, { label: "admin" })), "手动添加");
  assert.equal(
    runAnchor(run("availability", { due: 180, processed: 64 })),
    "35%",
  );
  assert.equal(runAnchor(run("availability", { due: 0, processed: 0 })), "0%");
  assert.equal(runAnchor(run("subscription", { pages: 3 })), "已读 3 页");
  const job = run("job", { done: 30, total: 120 }, { label: "采集 LoveLive!" });
  assert.equal(runTitle(job), "采集 LoveLive!");
  assert.equal(runSummary(job), "已处理 30 / 120");
  assert.equal(runAnchor(job), "25%");
  assert.equal(runSummary(run("job", {})), "");
});
