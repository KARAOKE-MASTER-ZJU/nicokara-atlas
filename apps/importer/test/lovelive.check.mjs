// LoveLive! 采集的行为检查：用保存的 LL-Fans 页面数据（已删去无关字段），不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  artistsFromCasts,
  embeddedData,
  lovelive,
  toCatalog,
} from "../src/sources/lovelive.ts";

const songs = JSON.parse(
  await readFile(new URL("./llfans-songs.json", import.meta.url), "utf8"),
);
// 按 Next.js 的方式把数据嵌进页面（分成两段推送，中间断在字符串里）
function page(key, value) {
  const text =
    '4e:T1,{"type":"next","value":{"data":{"' +
    key +
    '":' +
    JSON.stringify(value) +
    "}}}\n";
  const cut = Math.floor(text.length / 2);
  return [text.slice(0, cut), text.slice(cut)]
    .map(
      (part) =>
        `<script>self.__next_f.push([1,${JSON.stringify(part)}])</script>`,
    )
    .join("");
}

const version = (id, artist, isOriginal, subtitle = "") => ({
  id: String(id),
  name: null,
  subtitleString: subtitle,
  isOriginal,
  artistVariant: artist && { id: artist[0], displayName: artist[1] },
});

test("只收原唱：个人 Mix、TV size、纯伴奏都不另算", () => {
  const { songs: out, reviews } = toCatalog(songs);
  assert.deepEqual(
    out.map((s) => [s.ref, s.group, s.title, s.artists]),
    [
      [
        "llfans:song:1:artist:1",
        "llfans:song:1",
        "僕らのLIVE 君とのLIFE",
        ["μ's"],
      ],
      [
        "llfans:song:100:artist:3",
        "llfans:song:100",
        "乙姫心で恋宮殿",
        ["lily white"],
      ],
    ],
  );
  assert.deepEqual(out[0].categories, [["LoveLive!", "ラブライブ！"]]);
  assert.equal(out[0].note, "https://ll-fans.jp/data/song/1");
  assert.deepEqual(reviews, []);
});

test("以 isOriginal 为准：翻唱版编号更小也不选它；标了多个原唱的全收并同组，同名演唱者算一首", () => {
  const base = { series: [], name: "ホップ・ステップ・ワーイ！" };
  const { songs: out } = toCatalog([
    {
      ...base,
      id: "193",
      songVersions: [
        version(828, ["34", "CYaRon！"], false, "(CYaRon！ ver.)"),
        version(1044, ["2", "Aqours"], true),
      ],
    },
    {
      ...base,
      id: "356",
      name: "Memories",
      songVersions: [
        version(1490, ["50", "澁谷かのん"], true),
        version(1517, ["53", "嵐 千砂都"], true),
        version(1518, ["53", "嵐 千砂都"], true, "(TVサイズ)"),
        version(1519, ["60", "嵐 千砂都"], true),
      ],
    },
  ]);
  assert.deepEqual(
    out.map((s) => [s.group, s.artists]),
    [
      ["llfans:song:193", ["Aqours"]],
      ["llfans:song:356", ["澁谷かのん"]],
      ["llfans:song:356", ["嵐 千砂都"]],
    ],
  );
});

test("没标原唱的曲目取编号最小的具名版本", () => {
  const { songs: out } = toCatalog([
    {
      id: "800",
      name: "新歌",
      series: [],
      songVersions: [
        version(3001, null, false, "(Off Vocal)"),
        version(3003, ["9", "成员"], false),
        version(3002, ["8", "甲、乙・丙/D"], false),
      ],
    },
  ]);
  assert.deepEqual(
    out.map((s) => s.artists),
    [["甲", "乙・丙/D"]],
  );
});

test("成员 solo 的「 from 组合」不进署名，名字里本身的空格保留", () => {
  const { songs: out } = toCatalog([
    {
      id: "801",
      name: "ソロ曲",
      series: [],
      songVersions: [
        version(4001, ["21", "渡辺 曜 from Aqours"], true),
        version(
          4002,
          ["22", "高海千歌 from Aqours、桜内梨子 FROM Aqours"],
          true,
        ),
      ],
    },
  ]);
  assert.deepEqual(
    out.map((s) => s.artists),
    [["渡辺 曜"], ["高海千歌", "桜内梨子"]],
  );
});

test("没有演唱者的曲目记进需要人看；人工排除的曲目不收", () => {
  const { songs: out, reviews } = toCatalog([
    { ...songs[1], id: "300", songVersions: [songs[1].songVersions[1]] },
    { ...songs[1], id: "249" },
  ]);
  assert.deepEqual(out, []);
  assert.deepEqual(
    reviews.map((r) => r.kind),
    ["no_vocal_version"],
  );
  assert.equal(reviews[0].ref, "llfans:song:300");
  assert.equal(reviews[0].note, "https://ll-fans.jp/data/song/300");
  assert.deepEqual(
    reviews[0].categories,
    songs[1].series.map(({ name }) => ["LoveLive!", name]),
  );
  assert.deepEqual(reviews[0].artists, []);
});

const character = (fullName, series = "4") => ({
  character: { fullName, member: series ? { series: { id: series } } : null },
});
const casts = [
  { fullName: "Liyuu", characterCasts: [character("唐 可可")] },
  { fullName: "楠木ともり", characterCasts: [character("優木せつ菜", "3")] },
  { fullName: "林 鼓子", characterCasts: [character("優木せつ菜", "3")] },
  // 派生角色没有所属组合，照样建行
  {
    fullName: "新田恵海",
    characterCasts: [
      character("高坂穂乃果", "1"),
      character("竜崎クロウエル", null),
    ],
  },
  // スクールアイドルミュージカル：每年换演员，按「演员（角色役）」建行
  { fullName: "堀内まり菜", characterCasts: [character("椿 ルリカ", "5")] },
  {
    fullName: "鈴木まゆり",
    characterCasts: [character("皇 ユズハ", "5"), character("鈴賀レナ", "5")],
  },
];

test("演唱者：每个角色一行，换过声优的历任都写进别名；音乐剧按「演员（角色役）」各建一行", () => {
  assert.deepEqual(artistsFromCasts(casts), [
    { name: "唐 可可", aliases: ["Liyuu"] },
    { name: "優木せつ菜", aliases: ["楠木ともり", "林 鼓子"] },
    { name: "高坂穂乃果", aliases: ["新田恵海"] },
    { name: "竜崎クロウエル", aliases: ["新田恵海"] },
    {
      name: "堀内まり菜（椿 ルリカ役）",
      aliases: ["堀内まり菜", "椿 ルリカ"],
    },
    { name: "鈴木まゆり（皇 ユズハ役）", aliases: ["鈴木まゆり", "皇 ユズハ"] },
    { name: "鈴木まゆり（鈴賀レナ役）", aliases: ["鈴木まゆり", "鈴賀レナ"] },
  ]);
  // 音乐剧的角色名本身不建行
  assert.ok(!artistsFromCasts(casts).some((a) => a.name === "椿 ルリカ"));
});

test("采集：列表第 1 页从页面读、之后走分页接口，再逐首读页面；单页出错记下继续", async () => {
  const pages = new Map([
    [
      "https://ll-fans.jp/data/song",
      page("songs", {
        paginatorInfo: { currentPage: 1, hasMorePages: true, total: 3 },
        data: [
          { id: "1", name: "a" },
          { id: "100", name: "b" },
        ],
      }),
    ],
    [
      "https://ll-fans.jp/data/song/pages?page=2",
      JSON.stringify({
        data: {
          songs: {
            paginatorInfo: { currentPage: 2, hasMorePages: false, total: 3 },
            data: [{ id: "777", name: "c" }],
          },
        },
      }),
    ],
    ["https://ll-fans.jp/data/song/1", page("song", songs[0])],
    ["https://ll-fans.jp/data/song/100", page("song", songs[1])],
    ["https://ll-fans.jp/data/cast", page("casts", casts)],
  ]);
  const http = {
    async text(url) {
      if (!pages.has(url)) throw new Error("HTTP 500");
      return pages.get(url);
    },
    async json(url) {
      return JSON.parse(await this.text(url));
    },
  };
  const progress = [];
  const catalog = await lovelive.collect(http, (p) => progress.push(p));
  assert.equal(catalog.songs.length, 2);
  assert.deepEqual(
    catalog.failures.map((f) => f.url),
    ["https://ll-fans.jp/data/song/777"],
  );
  assert.deepEqual(progress.at(-1), { done: 3, total: 3 });
  assert.equal(catalog.artists.length, 7);
  assert.equal(embeddedData("<html></html>", "song"), null);
  // 本站已有曲目 1 的歌：不再读它的页面
  const read = [];
  const tracking = {
    async text(url) {
      read.push(url);
      return http.text(url);
    },
    async json(url) {
      return JSON.parse(await this.text(url));
    },
  };
  const incremental = await lovelive.collect(tracking, () => {}, {
    known: async () => new Set(["llfans:song:1:artist:1"]),
  });
  assert.ok(!read.includes("https://ll-fans.jp/data/song/1"));
  assert.deepEqual(
    incremental.songs.map((s) => s.ref),
    ["llfans:song:100:artist:3"],
  );
  assert.equal(incremental.total, 2);
});
