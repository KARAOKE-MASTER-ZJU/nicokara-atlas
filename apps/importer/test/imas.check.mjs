// 偶像大师采集的行为检查：用手写的 fujiwarahaji 数据，不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import {
  artistsFromIdols,
  imas,
  planDirectory,
  toSong,
  unitsByMembers,
} from "../src/sources/imas.ts";

const row = (song_id, name, music_type) => ({ song_id, name, music_type });
const list = [
  row(194, "メッセージ", "cg"),
  row(5728, "メッセージ", "sc"),
  row(3484, "アクセルレーション", "as"),
  row(7938, "アクセルレーション", "as"),
  row(9000, "某翻唱", "cover"),
  row(9001, "某混音", "remix"),
  row(14165, "総選挙曲", "cg"),
];
const idol = (name) => ({ type: "idol", name });
const idols = [
  { name: "詩花", cv: "高橋李依", production: "765" },
  { name: "レトラ", cv: "", production: "va-liv" },
  { name: "鷺沢文香", cv: "M・A・O", production: "cg" },
];

// 初代和现任成员不同、名字相同
const units = [
  {
    name: "もふもふえん（初代）",
    member: [
      { name: "岡村直央", cv: "矢野奨吾", production: "315" },
      { name: "姫野かのん（初代）", cv: "村瀬歩", production: "315" },
    ],
  },
  {
    name: "もふもふえん",
    member: [
      { name: "岡村直央", cv: "矢野奨吾", production: "315" },
      { name: "姫野かのん", cv: "某声优", production: "315" },
    ],
  },
];

test("演唱者：每个偶像一行，别名是声优；没有声优的不交，声优名照原文", () => {
  assert.deepEqual(artistsFromIdols(idols), [
    { name: "詩花", aliases: ["高橋李依"] },
    { name: "鷺沢文香", aliases: ["M・A・O"] },
  ]);
});

test("目录只收 8 个品牌；同名不同编号的歌都收，已核实的重复编号只留前者", () => {
  assert.deepEqual(
    planDirectory([
      ...list,
      row(3506, "Large Size Party", "sidem"),
      row(8065, "Large Size Party", "sidem"),
    ]).map((r) => String(r.song_id)),
    ["194", "3484", "3506", "5728", "14165"],
  );
});

test("一首歌：演唱者是关联偶像，标签为偶像大师与品牌；没有偶像的交给人看", () => {
  const reviews = [];
  const song = toSong(
    {
      ...row(194, "メッセージ", "cg"),
      member: [
        idol("島村卯月"),
        idol("渋谷凛"),
        idol("島村卯月"),
        { type: "cv", name: "大橋彩香" },
      ],
    },
    reviews,
  );
  assert.deepEqual(song, {
    ref: "fujiwarahaji:music:194",
    group: null,
    title: "メッセージ",
    artists: ["島村卯月", "渋谷凛"],
    aliases: [],
    categories: [["偶像大师", "シンデレラガールズ"]],
    note: "https://fujiwarahaji.me/music/cg/194",
  });
  assert.deepEqual(
    toSong(
      {
        ...row(560, "Advance", "cg"),
        member: [
          { type: "cv", name: "原紗友里" },
          { type: "cv", name: "青木瑠璃子" },
        ],
      },
      reviews,
    ).artists,
    ["原紗友里", "青木瑠璃子"],
    "声优名义的歌用声优名",
  );
  assert.deepEqual(
    toSong(
      {
        ...row(26, "お願い！シンデレラ", "cg"),
        member: Array.from({ length: 11 }, (_, i) => idol("偶像" + i)),
      },
      reviews,
    ).artists,
    ["シンデレラガールズ"],
    "超过 10 人写品牌名",
  );
  assert.equal(
    toSong(
      {
        ...row(27, "十人曲", "ml"),
        member: Array.from({ length: 10 }, (_, i) => idol("偶像" + i)),
      },
      reviews,
    ).artists.length,
    10,
  );
  assert.deepEqual(
    toSong({ ...row(14165, "総選挙曲", "cg"), member: [] }, reviews).artists,
    [],
  );
  assert.equal(reviews[0].kind, "imported_without_artist");
  assert.deepEqual(reviews[0].categories, [["偶像大师", "シンデレラガールズ"]]);
  assert.deepEqual(
    reviews.map((r) => r.ref),
    ["fujiwarahaji:music:14165"],
  );
});

test("成员和组合完全一致才写组合名；多一人、一批成员有两个组合名、不当组合的和其他企划的都写成员名", () => {
  const person = (name, cv, production = "sc") => ({ name, cv, production });
  const units = unitsByMembers([
    {
      name: "アルストロメリア",
      member: [
        person("大崎甘奈", "黒木ほの香"),
        person("桑山千雪", "芝崎典子"),
      ],
    },
    {
      name: "TRICK&amp;TREAT（初代）",
      member: [
        person("緒方智絵里", "大空直美"),
        person("三峰結華（初代）", ""),
      ],
    },
    {
      name: "TRICK&amp;TREAT",
      member: [person("緒方智絵里"), person("三峰結華")],
    },
    { name: "ディアマント", member: [person("甲"), person("乙")] },
    { name: "DIAMANT", member: [person("乙"), person("甲")] },
    { name: "彩", member: [person("清澄九郎"), person("華村翔真")] },
    { name: "CatChu!", member: [person("丙", "", "other"), person("丁")] },
    { name: "没有成员", member: null },
  ]);
  const artists = (...names) =>
    toSong({ ...row(1, "曲", "sc"), member: names.map(idol) }, [], units)
      .artists;
  assert.deepEqual(artists("桑山千雪", "大崎甘奈"), ["アルストロメリア"]);
  assert.deepEqual(artists("緒方智絵里", "三峰結華（初代）"), ["TRICK&TREAT"]);
  for (const names of [
    ["大崎甘奈"],
    ["大崎甘奈", "桑山千雪", "園田智代子"],
    ["甲", "乙"],
    ["清澄九郎", "華村翔真"],
    ["丙", "丁"],
  ])
    assert.deepEqual(artists(...names), names);
});

test("采集：逐首读详情；单首出错记下继续，被拦截就整次停下", async () => {
  const details = {
    194: { ...row(194, "メッセージ", "cg"), member: [idol("島村卯月")] },
    3484: { ...row(3484, "アクセルレーション", "as"), member: [idol("詩花")] },
  };
  const http = (blocked = false) => ({
    async json(url) {
      if (url.endsWith("list?type=music")) return list;
      if (url.endsWith("list?type=idol")) return idols;
      if (url.endsWith("list?type=unit")) return units;
      const id = new URL(url).searchParams.get("id");
      if (blocked && id === "3484") throw new Error("被拦截：HTTP 403");
      if (!details[id]) throw new Error("HTTP 500");
      return details[id];
    },
  });
  const catalog = await imas.collect(http(), () => {});
  assert.deepEqual(
    catalog.songs.map((s) => s.ref),
    ["fujiwarahaji:music:194", "fujiwarahaji:music:3484"],
  );
  assert.deepEqual(
    catalog.failures.map((f) => new URL(f.url).searchParams.get("id")),
    ["5728", "14165"],
    "没有详情的记下，继续读别的",
  );
  assert.deepEqual(catalog.artists.slice(0, 2), artistsFromIdols(idols));
  assert.deepEqual(
    catalog.artists.slice(2),
    [
      {
        name: "もふもふえん",
        aliases: [
          "岡村直央",
          "姫野かのん（初代）",
          "矢野奨吾",
          "村瀬歩",
          "姫野かのん",
          "某声优",
        ],
      },
    ],
    "组合也是演唱者，初代和现任合成一行",
  );
  await assert.rejects(
    imas.collect(http(true), () => {}),
    /被拦截/,
  );
});

test("本站已有的歌不再读详情，目录总数仍按全部算", async () => {
  const urls = [];
  const http = {
    async json(url) {
      urls.push(url);
      if (url.endsWith("list?type=music")) return list;
      if (url.endsWith("list?type=idol")) return idols;
      if (url.endsWith("list?type=unit")) return units;
      const id = new URL(url).searchParams.get("id");
      return { ...row(Number(id), "曲" + id, "cg"), member: [idol("某偶像")] };
    },
  };
  const catalog = await imas.collect(http, () => {}, {
    known: async (prefix) => {
      assert.equal(prefix, "fujiwarahaji:music:");
      return new Set(["fujiwarahaji:music:194", "fujiwarahaji:music:3484"]);
    },
  });
  assert.deepEqual(
    catalog.songs.map((s) => s.ref),
    ["fujiwarahaji:music:5728", "fujiwarahaji:music:14165"],
  );
  assert.equal(catalog.total, 4);
  assert.equal(catalog.artists.length, 3, "演唱者不随新歌多少变化");
  const detailIds = urls
    .map((url) => new URL(url).searchParams.get("id"))
    .filter((id) => id !== null);
  assert.ok(detailIds.includes("14165"));
  assert.ok(!detailIds.includes("194"));
  assert.ok(!detailIds.includes("3484"));
});
