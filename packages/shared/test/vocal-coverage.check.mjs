import test from "node:test";
import assert from "node:assert/strict";
import { inferVocal } from "@atlas/shared/rules/vocal-rules";
test("negative phrases, instrument sources and page precedence", () => {
  assert.equal(inferVocal("无原唱伴奏"), "off");
  assert.equal(inferVocal("on/off vocal", "字幕"), "unknown");
  assert.equal(inferVocal("纯K投屏"), "unknown");
});
test("总标题把各分 P 的版本列在一起时，不会因此把某个分 P 判错", () => {
  // 曲库实例：旧规则借总标题里的「伴奏」把 CD 音源的分 P 判成了 Off
  assert.equal(
    inferVocal("【卡拉OK字幕】OvertuRe - Roselia 有明/伴奏/CD音源", "CD音源"),
    "unknown",
  );
});

test("分 P 标题整个就是 on 或 off 时按它判，带其他字的不判，单 P 视频不受影响", () => {
  const title = "【ニコカラ】群青 on/off vocal";
  for (const part of ["off", "OFF", "(off)", " Off ", "ｏｆｆ", "（ＯＦＦ）"])
    assert.equal(inferVocal(title, part), "off", part);
  for (const part of ["on", "【on】", "[ON]", "「on」"])
    assert.equal(inferVocal(title, part), "on", part);
  for (const part of ["Stage off", "on the way", "off ver", "on/off", "onoff"])
    assert.equal(inferVocal(title, part), "unknown", part);
  // 单 P 视频没有分 P 标题：视频标题叫 off 也不按这条判
  assert.equal(inferVocal("off"), "unknown");
  assert.equal(inferVocal("Song off vocal"), "off");
});

test("分 P 标题整个就是 inst 判 Off、整个就是 vocal 判 On，带其他字的不判", () => {
  const title = "【ニコカラ】群青 inst/vocal";
  for (const part of [
    "inst",
    "Inst",
    "INST",
    "(inst)",
    "【Inst】",
    " ｉｎｓｔ ",
  ])
    assert.equal(inferVocal(title, part), "off", part);
  for (const part of ["vocal", "Vocal", "[VOCAL]", "（vocal）", "「Vocal」"])
    assert.equal(inferVocal(title, part), "on", part);
  for (const part of [
    "inst ver.",
    "instrumental",
    "ins",
    "vocal only",
    "vocals",
    "guide vocal",
    "inst/vocal",
  ])
    assert.equal(inferVocal(title, part), "unknown", part);
  // 已有规则的结果不变
  assert.equal(inferVocal(title, "vocal off"), "off");
  assert.equal(inferVocal(title, "vocal on"), "on");
  assert.equal(inferVocal(title, "off vocal"), "off");
  assert.equal(inferVocal(title, "on vocal"), "on");
  assert.equal(inferVocal(title, "off"), "off");
  assert.equal(inferVocal(title, "on"), "on");
  // 单 P 视频没有分 P 标题：视频标题叫 inst / vocal 也不按这条判
  assert.equal(inferVocal("inst"), "unknown");
  assert.equal(inferVocal("vocal"), "unknown");
});

test("没写 On / Off 时，和声、Karaoke ver、カラオケ ver 判 Off；写了的按写的判，两种都写的不判", () => {
  const title = "【ニコカラ】群青";
  for (const part of ["和声", "Karaoke ver.", "karaoke_version", "カラオケver"])
    assert.equal(inferVocal(title, part), "off", part);
  assert.equal(inferVocal("群青 (Karaoke Ver.)"), "off");
  assert.equal(inferVocal(title, "和声 on vocal"), "on");
  assert.equal(inferVocal("群青 Karaoke ver.【on/off vocal】"), "unknown");
  assert.equal(inferVocal("群青 和声【on vocal/off vocal】"), "unknown");
  // 多 P 只看分 P 标题
  assert.equal(inferVocal("群青 Karaoke ver.", "字幕"), "unknown");
  assert.equal(inferVocal(title, "karaoke verse"), "unknown");
});

// 曲库里真实出现过、之前没认出的写法：认不出就要多下载一次交给模型
test("on/off vocal 前后紧挨下划线或数字也认；off vocal 与伴奏同义，不算列举多个版本", () => {
  assert.equal(
    inferVocal("ノンブレス・オブリージュ", "offvocal_2mix±0"),
    "off",
  );
  assert.equal(
    inferVocal(
      "ギターと孤独と蒼い惑星",
      "ギターと孤独と蒼い惑星_on_vocal_-3key",
    ),
    "on",
  );
  assert.equal(inferVocal("Shiny Ray", "1ON VOCAL"), "on");
  assert.equal(
    inferVocal("【ニコカラ】紅蓮の弓矢／LinkedHorizon【offVocal】卡拉ok/伴奏"),
    "off",
  );
  assert.equal(inferVocal("【纯伴奏】YOASOBI-undead （off vocal）"), "off");
  // 真正列了两种版本的总标题仍然不当成分 P 标签
  assert.equal(inferVocal("春日影【on vocal/off vocal】"), "unknown");
});
