import test from "node:test";
import assert from "node:assert/strict";
import { createHttp } from "../src/http.ts";
import { readItunes } from "../src/itunes.ts";

test("日本区目录过滤演唱会、合并重复专辑、按八张分批并区分新旧缓存", async () => {
  const albums = Array.from({ length: 9 }, (_, i) => ({
    collectionId: i + 1,
    collectionName: "CD",
    releaseDate: i === 8 ? "2099-12-01" : "2020-01-01",
  }));
  const batches = [];
  const http = {
    async json(url, options) {
      const params = new URL(url).searchParams;
      assert.equal(params.get("country"), "jp");
      if (params.get("entity") === "album")
        return {
          results: [...albums, { collectionId: 10, collectionName: "Live" }],
        };
      const ids = params.get("id").split(",");
      batches.push([ids.length, options.cacheDays]);
      return {
        results: [
          { kind: "music-video" },
          ...ids.map((id) => ({
            kind: "song",
            collectionName: "CD",
            trackId: Number(id),
          })),
        ],
      };
    },
  };
  const songs = await readItunes(http, [1, 2], /live/i, () => {});
  assert.deepEqual(batches, [
    [8, 30],
    [1, 1],
  ]);
  assert.deepEqual(
    songs.map((t) => t.trackId),
    albums.map((a) => a.collectionId),
  );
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
