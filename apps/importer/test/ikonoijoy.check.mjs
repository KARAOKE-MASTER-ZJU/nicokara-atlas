import test from "node:test";
import assert from "node:assert/strict";
import { createHttp } from "../src/http.ts";
import { findCollector } from "../src/sources/index.ts";
import { readSekai } from "../src/sources/ikonoijoy.ts";

const bands = ["=LOVE", "≠ME", "≒JOY", "イコノイジョイ"];
const html = bands
  .map(
    (name, i) => `<h2><span>${name}</span></h2>
<table><tr><th>曲名</th><th>センター</th></tr>
<tr><td><a href="#">${["BPM170の君", "君の青に成る", "アマガミガール<br>feat. DJ ALICE", "トリプルデート"][i]}</a> (ユニット曲)</td><td>人名</td></tr>
<tr><td>タイトル未定</td></tr></table>`,
  )
  .join("");

test("符号系按曲目署名归团，先行配信、专辑复收、异盘与粉丝表沿用一个编号", async () => {
  const songs = [
    ["君の青に成る", 1477023494, "≠ME"],
    ["君の青に成る (Full Size)", 1477023494, "≠ME"],
    ["君の青に成る off vocal ver.", 1477023494, "≠ME"],
    ["アマガミガール (feat. DJ ALICE)", 1631260593, "≒JOY"],
    ["喝采パレード", 1477023494, "≠ME"],
    ["別の人", 42, "別人"],
    ["別の曲 (instrumental)", 1273762750, "=LOVE"],
  ];
  const http = {
    text: async () => html,
    json: async (url) => {
      const params = new URL(url).searchParams;
      assert.equal(params.get("country"), "jp");
      return {
        results:
          params.get("entity") === "album"
            ? [
                { collectionId: 1, collectionName: "Single" },
                { collectionId: 2, collectionName: "特別公演 2025" },
              ]
            : songs.map(([trackName, artistId, artistName], i) => ({
                kind: "song",
                artistId,
                artistName,
                trackId: 10 + i,
                trackName,
                collectionId: 1,
                collectionName: "Single",
              })),
      };
    },
  };
  const run = () => findCollector("ikonoijoy").collect(http, () => {});
  const first = await run();
  assert.equal(first.songs.length, 5);
  const single = first.songs.find((s) => s.title === "君の青に成る");
  assert.deepEqual(single.categories, [["符号系", "≠ME"]]);
  assert.ok(first.songs.some((s) => s.title === "BPM170の君へ"));
  songs.splice(0, 2);
  const second = await run();
  assert.equal(
    second.songs.find((s) => s.title === "君の青に成る").ref,
    single.ref,
  );
  assert.throws(() => readSekai("<html>defunct</html>"), /缺少曲目表/);
});

test("iTunes 429 后退避，连续请求遵守间隔", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const times = [];
  const http = createHttp({
    interval: 0,
    sleep: async (ms) => {
      now += ms;
    },
    fetcher: async () => {
      times.push(now);
      return times.length === 1
        ? new Response("", { status: 429 })
        : Response.json([]);
    },
  });
  await http.json("https://itunes.apple.com/lookup?id=1");
  await http.json("https://itunes.apple.com/lookup?id=2");
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 60000);
  assert.ok(times[2] - times[1] >= 4000);
});
