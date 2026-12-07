import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesSongTitle } from "@atlas/shared/rules/search-rules";
import {
  inferVideoTags,
  addExclusiveVideoTag,
} from "@atlas/shared/rules/tag-rules";

test("short names occupy a complete song-name segment without performer matching", () => {
  for (const [title, song, expected] of [
    ["【ニコカラ】R - Roselia", "R", true],
    ["【ニコカラ】Ｒ", "R", true],
    ["Candy Scar / Zombie Stage R1", "R", false],
    ["blender", "R", false],
    ["【ニコカラ】約束 / Duca", "約束", true],
    ["約束の絆", "約束", false],
    ["夜顔の告白", "顔", false],
    ["【顔】", "顔", true],
    ["【ニコカラ】春日影", "春日影", true],
    ["【ニコカラ】帝国少女【R Sound Design】", "R", false],
    ["【ニコカラ】圆形监狱【r-906】", "R", false],
    ["【ニコカラ】r-906", "R", false],
    ["【纯K投屏】R·I·O·T - RAISE A SUILEN", "R", false],
    ["【カラオケ】P.A.R.T.Y.", "R", false],
    ["【ニコカラ】曲 - Johnny R/monii", "R", false],
    ["【ニコカラ】シリーテラー - r-906 feat. IA :[R]", "R", true],
    ["【纯K投屏】R-Roselia", "R", true],
    ["【カラオケ】Roselia「R」", "R", true],
  ])
    assert.equal(matchesSongTitle(title, song), expected, `${song}: ${title}`);
});

test("opening and closing brackets delimit complete names without splitting names", () => {
  for (const [open, close] of [
    ["(", ")"],
    ["（", "）"],
    ["[", "]"],
    ["【", "】"],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["〈", "〉"],
    ["〔", "〕"],
    ["{", "}"],
  ]) {
    for (const title of [
      `【ニコカラ】${open}说明${close}未完成なラブレター${open}说明${close}`,
      `【ニコカラ】${open}未完成なラブレター${close}`,
    ])
      assert.equal(
        matchesSongTitle(title, "未完成なラブレター", true),
        true,
        title,
      );
    assert.equal(
      matchesSongTitle(
        `【ニコカラ】${open}未完成なラブレターの続き${close}`,
        "未完成なラブレター",
        true,
      ),
      false,
    );
    assert.equal(
      matchesSongTitle(
        `【ニコカラ】${open}前缀未完成なラブレター${close}`,
        "未完成なラブレター",
        true,
      ),
      false,
    );
  }
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】天球（そら）のMúsica",
      "天球(そら)のMúsica",
      true,
    ),
    true,
  );
});

test("overcrowded songs use complete song-name matching even for longer names", () => {
  assert.equal(
    matchesSongTitle("【ニコカラ】大好きだから / singer", "大好き！"),
    true,
  );
  assert.equal(
    matchesSongTitle("【ニコカラ】大好きだから / singer", "大好き！", true),
    false,
  );
  assert.equal(
    matchesSongTitle("【ニコカラ】大好き！ / singer", "大好き！", true),
    true,
  );
  assert.equal(
    matchesSongTitle("【KTV字幕】「大大大大大好きな君へ」", "大好き！", true),
    false,
  );
});

test("complete names protect internal punctuation and reject partial names", () => {
  for (const [title, song, expected] of [
    ["【ニコカラ】Neo-Aspect - Roselia", "Neo-Aspect", true],
    [
      "【ニコカラ】ゆら・ゆらRing-Dong-Dance / Off Vocal",
      "ゆら・ゆらRing-Dong-Dance",
      true,
    ],
    ["Ave Mujica - 天球（そら）のMúsica", "天球(そら)のMúsica", true],
    [
      "【ニコカラ】春日影 (MyGO!!!!! ver.) - MyGO",
      "春日影(MyGO!!!!! ver.)",
      true,
    ],
    [
      "【ニコカラ】STAR BEAT!～ホシノコドウ～",
      "STAR BEAT!〜ホシノコドウ〜",
      true,
    ],
    ["【ニコカラ】ONENESS HARMONY", "ONENESS", false],
    ["【KTV】Jumpin'! Dancin'!", "Jumpin'", false],
    ["【ニコカラ】大好きな君へ", "大好き！", false],
    ["【ニコカラ】FIRE BIRD", "R", false],
    [
      "[ニコカラ/纯k投屏]－HEROIC   ADVENT－Roselia[自用]",
      "－HEROIC ADVENT－",
      true,
    ],
    ['【ニコカラ】"Say cheese!!!!!"（on vocal）', "“Say cheese!!!!!”", true],
    ["【ニコカラ】「Say cheese!!!!!」", "“Say cheese!!!!!”", true],
    ["【ニコカラ】Say Cheese! - 6NATZ", "“Say cheese!!!!!”", false],
  ])
    assert.equal(matchesSongTitle(title, song, true), expected, title);
});

test("each part supplies its own vocal type", () => {
  const title = "【ニコカラ】Song (on/off vocal)";
  assert.deepEqual(inferVideoTags(title, "on vocal"), ["on"]);
  assert.deepEqual(inferVideoTags(title, "off vocal"), ["off"]);
  assert.deepEqual(inferVideoTags("Song off vocal", "原唱"), ["on"]);
  assert.deepEqual(inferVideoTags("Song on vocal", "伴奏"), ["off"]);
  assert.deepEqual(inferVideoTags(title, "vocal off"), ["off"]);
  assert.deepEqual(inferVideoTags("Song_on vocal"), ["on"]);
  assert.deepEqual(inferVideoTags("Song on vocal", "on/off"), []);
  assert.deepEqual(inferVideoTags("Keep on Riddim"), []);
  assert.deepEqual(inferVideoTags("Song CD/伴奏音源", "伴奏音源"), ["off"]);
  assert.deepEqual(inferVideoTags("Song on+off vocal"), []);
  assert.deepEqual(inferVideoTags("Song off vocal"), ["off"]);
});

test("On and Off are exclusive; the newly added tag wins", () => {
  assert.deepEqual(addExclusiveVideoTag(["live", "off"], "on"), ["live", "on"]);
  assert.deepEqual(addExclusiveVideoTag(["on", "custom-x"], "off"), [
    "custom-x",
    "off",
  ]);
  assert.deepEqual(addExclusiveVideoTag(["on", "off"], "on"), ["on"]);
  assert.deepEqual(addExclusiveVideoTag(["off"], "off"), ["off"]);
});

test("Live wording never creates a Live tag", () => {
  for (const title of [
    "动画LIVE",
    "7th live",
    "现场演唱会",
    "ライブ",
    "concert",
  ]) {
    assert.deepEqual(inferVideoTags(title), []);
    assert.deepEqual(inferVideoTags(title, "on vocal"), ["on"]);
    assert.deepEqual(inferVideoTags(title, "off vocal"), ["off"]);
  }
});

test("long names permit exactly one kana substitution with complete boundaries", () => {
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリーム On Vocal",
      "キラキラドリーム",
      true,
    ),
    true,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリーメ On Vocal",
      "キラキラドリーム",
      true,
    ),
    true,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドレメム On Vocal",
      "キラキラドリーム",
      true,
    ),
    false,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリー On Vocal",
      "キラキラドリーム",
      true,
    ),
    false,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリーメの歌",
      "キラキラドリーム",
      true,
    ),
    false,
  );
  assert.equal(
    matchesSongTitle("【ニコカラ】きらきる", "きらきら", true),
    false,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリーメX",
      "キラキラドリームX",
      true,
    ),
    true,
  );
  assert.equal(
    matchesSongTitle(
      "【ニコカラ】キラキラドリームY",
      "キラキラドリームX",
      true,
    ),
    false,
  );
});

test("long vowel mark is one kana substitution, keeping full parenthetical name", () => {
  assert.equal(
    matchesSongTitle(
      "【纯K投屏/自用】二重の虹(ダブルレインボー) - Poppin'Party",
      "二重の虹(ダブル レインボウ)",
      true,
    ),
    true,
  );
  assert.equal(
    matchesSongTitle(
      "【纯K投屏】二重の虹(ダブレレインボー)",
      "二重の虹(ダブル レインボウ)",
      true,
    ),
    false,
  );
});
