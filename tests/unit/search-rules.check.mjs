import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchesSongTitle,
  acceptsSearchRow,
  classifyResource,
  createPublishedBaseline,
  filterSearchRows,
} from "@atlas/shared/rules/search-rules";
import {
  inferVideoTags,
  inferSiblingVocalTags,
  addExclusiveVideoTag,
  screenVideoDurations,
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

test("uploader and singing words do not exclude keyword matches", () => {
  assert.equal(
    acceptsSearchRow({
      歌曲名: "約束",
      标题: "【ビリカラ】約束 / cover",
      UP主: "KannaTokiba",
    }),
    true,
  );
});

test("formatting, metadata and per-page names do not require an artist match", () => {
  for (const [title, song] of [
    ["【纯K投屏】Yes! BanG Dream!", "Yes! BanG_Dream!"],
    ["【ニコカラ】Firebird - Another Artist", "FIRE BIRD"],
    ["「ニコカラ」KiLLKiSS", "KiLLKiSS"],
    ["【ニコカラ】FIRE BIRD『作品说明』", "FIRE BIRD"],
    ["【カラオケ】碧天伴走 ⧸ Whatever", "碧天伴走"],
    ["【卡拉OK字幕】Returns Full.ver", "Returns"],
    ["【純K】栞-MYGO!!!!!", "栞"],
    ["【純K】R-OtherArtist", "R"],
  ])
    assert.equal(matchesSongTitle(title, song, true), true, title);
  assert.equal(
    acceptsSearchRow(
      {
        标题: "【ニコカラ】合集说明",
        分P标题: "春日影 (MyGO!!!!! ver.) - MV ver",
        歌曲名: "春日影 (MyGO!!!!! ver.)",
      },
      true,
    ),
    true,
  );
});

test("published protection applies only to the exact song/BV/page, with no special medley exclusion", () => {
  const data = {
    tracks: [{ id: "a", title: "音一会" }],
    versions: [{ id: "v", trackId: "a" }],
    videos: [
      { songVersionId: "v", url: "https://www.bilibili.com/video/BVabc/?p=2" },
    ],
  };
  const baseline = createPublishedBaseline(data);
  const resource = {
    title: "未知标题",
    songName: "音一会",
    trackId: "a",
    url: "https://www.bilibili.com/video/BVabc/?p=2",
  };
  assert.equal(
    classifyResource(resource, baseline).reason,
    "published-association-preserved",
  );
  assert.equal(
    classifyResource({ ...resource, trackId: "b" }, baseline).status,
    "excluded",
  );
  assert.equal(
    classifyResource(
      { ...resource, url: "https://www.bilibili.com/video/BVabc/?p=1" },
      baseline,
    ).status,
    "excluded",
  );
  assert.equal(
    classifyResource({ ...resource, title: "音一会+焚音打" }, baseline).status,
    "accepted",
  );
  assert.equal(
    matchesSongTitle("【ニコカラ】Song（串烧 / medley）", "Song", true),
    true,
  );
  assert.equal(
    filterSearchRows([
      {
        歌曲名: "ONENESS",
        标题: "【ニコカラ】ONENESS HARMONY",
        URL: "https://example.com",
      },
    ]).length,
    0,
  );
});

test("each part supplies its own vocal type", () => {
  const title = "【ニコカラ】Song (on/off vocal)";
  assert.deepEqual(inferVideoTags(title, "on vocal"), ["on"]);
  assert.deepEqual(inferVideoTags(title, "off vocal"), ["off"]);
  assert.deepEqual(inferVideoTags("Song off vocal", "原唱"), ["on"]);
  assert.deepEqual(inferVideoTags("Song on vocal", "伴奏"), ["off"]);
  assert.deepEqual(inferVideoTags("Song off vocal", "仅封面"), ["off"]);
  assert.deepEqual(inferVideoTags(title, "Song (On)"), ["on"]);
  assert.deepEqual(inferVideoTags(title, "vocal off"), ["off"]);
  assert.deepEqual(inferVideoTags("Song_on vocal"), ["on"]);
  assert.deepEqual(inferVideoTags("Song on vocal", "假名注音"), ["on"]);
  assert.deepEqual(inferVideoTags(title, "和声"), ["off"]);
  assert.deepEqual(inferVideoTags("Song on vocal", "on/off"), []);
  assert.deepEqual(inferVideoTags("Keep on Riddim"), []);
  assert.deepEqual(inferVideoTags("Song CD/伴奏音源", "CD音源"), ["on"]);
  assert.deepEqual(inferVideoTags("Song CD/伴奏音源", "伴奏音源"), ["off"]);
  assert.deepEqual(inferVideoTags("Song on+off vocal"), []);
  assert.deepEqual(inferVideoTags("Song off vocal"), ["off"]);
});

test("one or more Off pages supply On only to untagged siblings of the same BV", () => {
  const make = (bv, page, tags = []) => ({
    url: `https://www.bilibili.com/video/${bv}/?p=${page}`,
    sourcePartTitle: "假名",
    tagIds: tags,
  });
  const videos = [
    make("BVabc", 1, ["off"]),
    make("BVabc", 2, ["live"]),
    make("BVabc", 3, ["on"]),
    make("BVother", 1),
    make("BVsingle", 1, ["off"]),
    make("BVmulti", 1, ["off"]),
    make("BVmulti", 2, ["off"]),
    make("BVmulti", 3),
  ];
  assert.equal(inferSiblingVocalTags(videos), 2);
  assert.deepEqual(videos[1].tagIds, ["live", "on"]);
  assert.deepEqual(videos[3].tagIds, []);
  assert.deepEqual(videos[7].tagIds, ["on"]);
  assert.equal(inferSiblingVocalTags(videos), 0);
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

test("duration screening is strict at 20 seconds and 10 minutes, once per video", () => {
  const videos = ["0:19", "0:20", "10:00", "10:01", "1:00:00", "", "bad"].map(
    (duration) => ({ duration, tagIds: ["on"] }),
  );
  assert.equal(screenVideoDurations(videos), 3);
  assert.deepEqual(videos[0].tagIds, ["on", "custom-time-anomaly"]);
  assert.deepEqual(videos[1].tagIds, ["on"]);
  assert.deepEqual(videos[2].tagIds, ["on"]);
  assert.equal(videos[5].durationScreened, undefined);
  videos[0].tagIds = ["on"];
  assert.equal(screenVideoDurations(videos), 0);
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
