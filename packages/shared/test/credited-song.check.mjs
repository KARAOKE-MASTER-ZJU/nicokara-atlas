import assert from "node:assert/strict";
import test from "node:test";
import { matchesCreditedSong } from "../dist/rules/search-rules.js";

test("同名曲和别名必须在署名之外有证据，团名可以含编号或空格", () => {
  const matches = (text, title, aliases = []) =>
    matchesCreditedSong(text, title, aliases, ["星空 48"]);
  assert.equal(matches("星空48 未知曲 星空48", "星空"), false);
  assert.equal(matches("星空48 未知曲", "另一首", ["星空"]), false);
  assert.equal(matches("星空４８ - 星空", "星空"), true);
  assert.equal(matches("星空48 - 别名", "星空48", ["别名"]), true);
  assert.equal(matches("星空48", "星空48"), false);
  assert.equal(matches("星空48 / 星空 48", "星空48"), true);
});
test("保留数学符号，普通英文和一次署名不能触发同名曲", () => {
  assert.equal(
    matchesCreditedSong("Come On 君の青に成る", "君の青に成る", [], ["≠ME"]),
    false,
  );
  assert.equal(matchesCreditedSong("≠ME - Come On", "≠ME", [], ["≠ME"]), false);
  assert.equal(matchesCreditedSong("≠ME - ≠ME", "≠ME", [], ["≠ME"]), true);
  assert.equal(
    matchesCreditedSong("＝LOVE - 夢の続き", "夢の続き", [], ["=LOVE"]),
    true,
  );
  assert.equal(
    matchesCreditedSong("≒JOYFUL - 曲目甲", "曲目甲", [], ["≒JOY"]),
    false,
  );
});
