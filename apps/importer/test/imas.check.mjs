// 偶像大师采集的行为检查：用手写的 fujiwarahaji 数据，不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import { imas, planDirectory, toSong } from "../src/sources/imas.ts";

const row = (song_id, name, music_type) => ({ song_id, name, music_type });
const list = [
  row(194, "メッセージ", "cg"),
  row(5728, "Message", "sc"),
  row(3484, "アクセルレーション", "as"),
  row(7938, "アクセルレーション", "as"),
  row(9000, "某翻唱", "cover"),
  row(9001, "某混音", "remix"),
  row(14165, "総選挙曲", "cg"),
];
const idol = (name) => ({ type: "idol", name });

test("目录只收 8 个品牌，去掉人工排除与已核实的重复编号", () => {
  assert.deepEqual(
    planDirectory(list).map((r) => String(r.song_id)),
    ["194", "3484", "14165"],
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

test("采集：逐首读详情；单首出错记下继续，被拦截就整次停下", async () => {
  const details = {
    194: { ...row(194, "メッセージ", "cg"), member: [idol("島村卯月")] },
    3484: { ...row(3484, "アクセルレーション", "as"), member: [idol("詩花")] },
  };
  const http = (blocked = false) => ({
    async json(url) {
      if (url.endsWith("list?type=music")) return list;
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
  assert.equal(catalog.failures.length, 1);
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
    ["fujiwarahaji:music:14165"],
  );
  assert.equal(catalog.total, 3);
  const detailIds = urls
    .map((url) => new URL(url).searchParams.get("id"))
    .filter((id) => id !== null);
  assert.ok(detailIds.includes("14165"));
  assert.ok(!detailIds.includes("194"));
  assert.ok(!detailIds.includes("3484"));
});
