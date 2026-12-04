// 人声判定规则：沿用旧版 2026-10-11 定下的阈值，边界按原样（灰区占比要严格大于 60%）
import test from "node:test";
import assert from "node:assert/strict";
import { classifyVocal } from "@atlas/shared/rules/vocal";

test("Singing 均值 ≤ 0.004 为 Off，≥ 0.03 为 On，中间是灰区", () => {
  assert.equal(classifyVocal(0.004, 0), "off");
  assert.equal(classifyVocal(0.0041, 0), "review");
  assert.equal(classifyVocal(0.03, 0), "on");
  assert.equal(classifyVocal(0.029, 0.5), "review");
});

test("灰区里均值 ≥ 0.01 且演唱占比严格大于 60% 才算 On", () => {
  assert.equal(classifyVocal(0.01, 0.61), "on");
  assert.equal(classifyVocal(0.01, 0.6), "review");
  assert.equal(classifyVocal(0.0099, 0.9), "review");
});

test("分数缺失或时长不在 10 秒到 12 分钟之间的不自动判定", () => {
  assert.equal(classifyVocal(null, null), "review");
  assert.equal(classifyVocal(Number.NaN, 0.9), "review");
  assert.equal(classifyVocal(0.05, 0.9, 9), "review");
  assert.equal(classifyVocal(0.05, 0.9, 721), "review");
  assert.equal(classifyVocal(0.05, 0.9, 300), "on");
});
