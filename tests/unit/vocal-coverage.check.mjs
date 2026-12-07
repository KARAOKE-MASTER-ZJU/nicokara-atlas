import test from "node:test";
import assert from "node:assert/strict";
import {
  inferVideoTags,
  addExclusiveVideoTag,
} from "@atlas/shared/rules/tag-rules";
test("negative phrases, instrument sources and page precedence", () => {
  assert.deepEqual(inferVideoTags("无原唱伴奏"), ["off"]);
  assert.deepEqual(inferVideoTags("on/off vocal", "字幕"), []);
  assert.deepEqual(inferVideoTags("纯K投屏"), []);
});
test("historical references no longer supply labels", () => {
  assert.deepEqual(
    inferVideoTags(
      "Unknown",
      "",
      "https://www.bilibili.com/video/BV1VaEJ6ZE5o/",
    ),
    [],
  );
  assert.deepEqual(
    inferVideoTags(
      "Unknown",
      "",
      "https://www.bilibili.com/video/BV1VaEJ6ZE5o/?p=2",
    ),
    [],
  );
});
test("总标题把各分 P 的版本列在一起时，不会因此把某个分 P 判错", () => {
  // 曲库实例：旧规则借总标题里的「伴奏」把 CD 音源的分 P 判成了 Off
  assert.deepEqual(
    inferVideoTags(
      "【卡拉OK字幕】OvertuRe - Roselia 有明/伴奏/CD音源",
      "CD音源",
    ),
    [],
  );
});

// 曲库里真实出现过、之前没认出的写法：认不出就要多下载一次交给模型
test("on/off vocal 前后紧挨下划线或数字也认；off vocal 与伴奏同义，不算列举多个版本", () => {
  assert.deepEqual(
    inferVideoTags("ノンブレス・オブリージュ", "offvocal_2mix±0"),
    ["off"],
  );
  assert.deepEqual(
    inferVideoTags(
      "ギターと孤独と蒼い惑星",
      "ギターと孤独と蒼い惑星_on_vocal_-3key",
    ),
    ["on"],
  );
  assert.deepEqual(inferVideoTags("Shiny Ray", "1ON VOCAL"), ["on"]);
  assert.deepEqual(
    inferVideoTags(
      "【ニコカラ】紅蓮の弓矢／LinkedHorizon【offVocal】卡拉ok/伴奏",
    ),
    ["off"],
  );
  assert.deepEqual(inferVideoTags("【纯伴奏】YOASOBI-undead （off vocal）"), [
    "off",
  ]);
  // 真正列了两种版本的总标题仍然不当成分 P 标签
  assert.deepEqual(inferVideoTags("春日影【on vocal/off vocal】"), []);
});

test("On、Off、未标注Vocal 三选一：后加的替换掉原来的，其他标签不动", () => {
  for (const id of ["on", "off", "vocal-unmarked"])
    assert.deepEqual(
      addExclusiveVideoTag(["on", "off", "vocal-unmarked", "live"], id),
      ["live", id],
    );
});
