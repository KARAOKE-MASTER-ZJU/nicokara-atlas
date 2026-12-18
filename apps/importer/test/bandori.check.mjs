// BanG Dream! 采集的行为检查：用手写的小份 Bestdori / Moenotes 数据，不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import {
  bandori,
  fromBestdori,
  fromMoenotes,
  mergeBandori,
} from "../src/sources/bandori.ts";

const bands = {
  1: { bandName: ["Poppin'Party"] },
  5: { bandName: ["Roselia"] },
  24: { bandName: ["コラボレーション"] },
  45: { bandName: ["MyGO!!!!!"] },
};
const jp = (title, extra = {}) => ({
  tag: "normal",
  bandId: 1,
  musicTitle: [title, title + " (EN)", null, title, null],
  publishedAt: ["1462071600000"],
  ...extra,
});
const bestdori = {
  1: jp("Yes! BanG_Dream!"),
  87: jp("残酷な天使のテーゼ", { tag: "anime", bandId: 5 }),
  98: jp("海外のみ", { publishedAt: [null, "1"] }),
  273: jp("[原曲] final phase", { tag: "tie_up", bandId: 24 }),
  460: jp("迷星叫", { bandId: 45 }),
  598: jp("[超高難易度 SPECIAL] 残酷な天使のテーゼ", {
    tag: "anime",
    bandId: 5,
  }),
  217: jp("[FULL] ON YOUR MARK", { bandId: 1 }),
  786: jp("ときめき", { bandId: 1 }),
  790: jp("ときめき", { bandId: 1 }),
};
const text = (id, japanese, english) => ({ id, japanese, english });
const moenotes = {
  music: [
    { id: 100001, titleTextID: "t1", bandIDs: [1], musicCategories: [1] },
    { id: 100041, titleTextID: "t2", bandIDs: [2], musicCategories: [4] },
    { id: 100050, titleTextID: "t3", bandIDs: [2], musicCategories: [7] },
    { id: 100060, titleTextID: "t4", bandIDs: [1], musicCategories: [4] },
  ],
  bands: [
    { id: 1, nameTextID: "b1" },
    { id: 2, nameTextID: "b2" },
  ],
  categories: [
    { id: 1, textKey: "c1" },
    { id: 4, textKey: "c4" },
    { id: 7, textKey: "c7" },
  ],
  texts: [
    text("t1", "迷星叫", "Mayoiuta"),
    text("t2", "残酷な天使のテーゼ", "A Cruel Angel's Thesis"),
    text("t3", "Abracadabra"),
    text("t4", "迷星叫", "Music_Title_1"),
    text("b1", "MyGO!!!!!"),
    text("b2", "Ave Mujica"),
    text("c1", "オリジナル"),
    text("c4", "アニメ"),
    text("c7", "その他"),
  ],
};

test("Bestdori：只收日服已上线的；联动分类不当演唱者；谱面条目与重复录入不另收", () => {
  const reviews = [];
  const out = fromBestdori(bestdori, bands, reviews);
  assert.deepEqual(
    out.map((e) => [e.song.ref, e.song.title, e.song.artists, e.kind]),
    [
      ["bestdori:music:1", "Yes! BanG_Dream!", ["Poppin'Party"], "original"],
      ["bestdori:music:87", "残酷な天使のテーゼ", ["Roselia"], "cover"],
      ["bestdori:music:460", "迷星叫", ["MyGO!!!!!"], "original"],
      ["bestdori:music:786", "ときめき", ["Poppin'Party"], "original"],
      ["bestdori:music:217", "ON YOUR MARK", ["Poppin'Party"], "original"],
    ],
  );
  assert.deepEqual(out[0].song.aliases, ["Yes! BanG_Dream! (EN)"]);
  assert.deepEqual(
    reviews.map((r) => [r.kind, r.ref]),
    [
      ["missing_artist", "bestdori:music:273"],
      ["duplicate_entry", "bestdori:music:790"],
    ],
  );
});

test("Moenotes：オリジナル 为原创、アニメ等算翻唱、其他分类交给人看；占位文字不当别名", () => {
  const reviews = [];
  const out = fromMoenotes(moenotes, reviews);
  assert.deepEqual(
    out.map((e) => [e.song.ref, e.song.artists, e.kind, e.song.aliases]),
    [
      ["moenotes:music:100001", ["MyGO!!!!!"], "original", ["Mayoiuta"]],
      [
        "moenotes:music:100041",
        ["Ave Mujica"],
        "cover",
        ["A Cruel Angel's Thesis"],
      ],
      ["moenotes:music:100060", ["MyGO!!!!!"], "cover", []],
    ],
  );
  assert.deepEqual(
    reviews.map((r) => r.kind),
    ["unknown_category"],
  );
});

test("Bestdori 合唱乐队名按「×」拆成多项；同名歌去重和与 Moenotes 合并都按拆开后的演唱者比", () => {
  const duet = { 30: { bandName: ["Afterglow×香澄"] } };
  const reviews = [];
  const entries = fromBestdori(
    {
      501: jp("ツナグ、ソラモヨウ", { tag: "anime", bandId: 30 }),
      502: jp("ツナグ、ソラモヨウ", { tag: "anime", bandId: 30 }),
    },
    { ...bands, ...duet },
    reviews,
  );
  assert.deepEqual(
    entries.map((entry) => entry.song.artists),
    [["Afterglow", "香澄"]],
  );
  assert.deepEqual(
    reviews.map((r) => r.kind),
    ["duplicate_entry"],
  );
  const merged = mergeBandori(
    entries,
    fromMoenotes(
      {
        ...moenotes,
        music: [
          {
            id: 100070,
            titleTextID: "duet",
            bandIDs: [1],
            bandNameTextID: "duetCredit",
            musicCategories: [4],
          },
        ],
        texts: [
          ...moenotes.texts,
          text("duet", "ツナグ、ソラモヨウ"),
          text("duetCredit", "Afterglow × 香澄"),
        ],
      },
      [],
    ),
    [],
  );
  assert.deepEqual(
    merged.map((song) => [song.ref, song.artists]),
    [["bestdori:music:501", ["Afterglow", "香澄"]]],
    "Moenotes 的同一首并进 Bestdori 那首",
  );
});

test("Moenotes 联合署名按「×」拆成多项，其他符号保留；仅有乐队编号时每支乐队各占一项", () => {
  const source = moenotes.music[0];
  const entries = fromMoenotes(
    {
      ...moenotes,
      music: [
        { ...source, bandIDs: [1, 2], bandNameTextID: "credit" },
        { ...source, id: 100002, bandIDs: [1, 2, 1] },
      ],
      texts: [
        ...moenotes.texts,
        text("credit", "甲・乙/丙 × 丁×ハロー、ハッピーワールド！"),
      ],
    },
    [],
  );
  assert.deepEqual(
    entries.map((entry) => entry.song.artists),
    [
      ["甲・乙/丙", "丁", "ハロー、ハッピーワールド！"],
      ["MyGO!!!!!", "Ave Mujica"],
    ],
  );
  const versions = mergeBandori(
    fromBestdori({ 460: bestdori[460] }, bands, []),
    [entries[1]],
    [],
  );
  assert.deepEqual(
    versions.map((song) => song.ref),
    ["bestdori:music:460", "moenotes:music:100002"],
    "同名合作曲保留自己的编号",
  );
});

test("合并：标题与演唱者都相同才算同一首，编号用 Bestdori 的；翻唱 / 原创判断不一致交给人看", () => {
  const reviews = [];
  const songs = mergeBandori(
    fromBestdori(bestdori, bands, []),
    fromMoenotes(moenotes, []),
    reviews,
  );
  const mygo = songs.filter((s) => s.title === "迷星叫");
  assert.deepEqual(
    mygo.map((s) => s.ref),
    ["bestdori:music:460"],
    "两条 Moenotes 迷星叫都并进 Bestdori 那首",
  );
  assert.ok(mygo[0].aliases.includes("Mayoiuta"));
  assert.deepEqual(
    songs.filter((s) => s.title === "残酷な天使のテーゼ").map((s) => s.ref),
    ["bestdori:music:87", "moenotes:music:100041"],
    "不同乐队的翻唱各算一首",
  );
  assert.deepEqual(
    songs.find((s) => s.ref === "bestdori:music:87").categories,
    [["BanG Dream!", "BanG Dream!翻唱曲"]],
  );
  assert.deepEqual(
    reviews.map((r) => [r.kind, r.ref]),
    [["type_conflict", "bestdori:music:460"]],
  );
});

test("缺少乐队或分类时保留可补录的字段，多首候选只供核对", () => {
  const reviews = [];
  fromBestdori(bestdori, bands, reviews);
  const missing = reviews.find((r) => r.ref === "bestdori:music:273");
  assert.deepEqual(missing.artists, []);
  assert.deepEqual(missing.categories, [["BanG Dream!", "BanG Dream!翻唱曲"]]);
  assert.equal(missing.note, "https://bestdori.com/info/songs/273");
  fromMoenotes(moenotes, reviews);
  const other = reviews.find((r) => r.kind === "unknown_category");
  assert.deepEqual(other.artists, ["Ave Mujica"]);
  assert.deepEqual(other.categories, [["BanG Dream!"]]);
  assert.equal(other.note, "https://bdon.moe/music/100050");

  const candidates = fromBestdori(
    {
      1: jp("甲", { musicTitle: ["甲", "共用译名"] }),
      2: jp("乙", { musicTitle: ["乙", "共用译名"] }),
    },
    bands,
    [],
  );
  const entry = {
    kind: "original",
    song: {
      ...candidates[0].song,
      ref: "moenotes:music:3",
      title: "丙",
      aliases: ["共用译名"],
    },
  };
  const ambiguous = [];
  assert.deepEqual(
    mergeBandori(candidates, [entry], ambiguous).map((song) => song.ref),
    ["bestdori:music:1", "bestdori:music:2"],
  );
  assert.deepEqual(ambiguous[0].matches, [
    "bestdori:music:1",
    "bestdori:music:2",
  ]);
  assert.equal(ambiguous[0].ref, "moenotes:music:3");
  assert.equal(ambiguous[0].kind, "ambiguous_match");
});

test("采集合并两个来源的歌曲并报告完成进度", async () => {
  const tables = {
    MasterLiveMusic: moenotes.music,
    MasterBand: {
      _allData: moenotes.bands.map((r) => ({
        _id: r.id,
        nameTextID: r.nameTextID,
      })),
    },
    MasterLiveMusicCategory: moenotes.categories,
    MasterText: moenotes.texts,
  };
  const http = {
    async json(url) {
      if (url.endsWith("songs/all.7.json")) return bestdori;
      if (url.endsWith("bands/all.1.json")) return bands;
      return tables[url.split("/").pop().replace(".json", "")];
    },
  };
  const progress = [];
  const catalog = await bandori.collect(http, (p) => progress.push(p));
  assert.equal(catalog.source, "bandori");
  assert.deepEqual(catalog.songs.map((song) => song.ref).sort(), [
    "bestdori:music:1",
    "bestdori:music:217",
    "bestdori:music:460",
    "bestdori:music:786",
    "bestdori:music:87",
    "moenotes:music:100041",
  ]);
  const { done, total } = progress.at(-1);
  assert.ok(total > 0);
  assert.equal(done, total);
});
