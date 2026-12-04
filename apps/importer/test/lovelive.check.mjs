// LoveLive! 采集的行为检查：用保存的 LL-Fans 页面数据（已删去无关字段），不连外部网站
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { embeddedData, lovelive, toCatalog } from "../src/sources/lovelive.ts";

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

test("每个演唱者一首：原唱组合与个人 Mix 各算一首并同组，纯伴奏与 TV size 不另算", () => {
  const { songs: out, reviews } = toCatalog(songs);
  const live = out.filter((s) => s.group === "llfans:song:1");
  assert.equal(live.length, 10, "μ's + 9 个人 Mix");
  assert.deepEqual(
    live.slice(0, 2).map((s) => [s.ref, s.title, s.artist]),
    [
      ["llfans:song:1:artist:1", "僕らのLIVE 君とのLIFE", "μ's"],
      ["llfans:song:1:artist:6", "僕らのLIVE 君とのLIFE", "高坂穂乃果"],
    ],
  );
  assert.deepEqual(live[0].tags, [
    { name: "LoveLive!", kind: "series" },
    { name: "ラブライブ！", kind: "series" },
  ]);
  assert.equal(live[0].note, "https://ll-fans.jp/data/song/1");
  const lily = out.filter((s) => s.group === "llfans:song:100");
  assert.deepEqual(
    lily.map((s) => s.artist),
    ["lily white"],
  );
  assert.deepEqual(reviews, []);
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
  assert.equal(catalog.songs.length, 11);
  assert.deepEqual(
    catalog.failures.map((f) => f.url),
    ["https://ll-fans.jp/data/song/777"],
  );
  assert.deepEqual(progress.at(-1), { done: 3, total: 3 });
  assert.equal(embeddedData("<html></html>", "song"), null);
});
