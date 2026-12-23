import test from "node:test";
import assert from "node:assert/strict";
import { createHttp } from "../src/http.ts";
import { itunesHost, readItunes } from "../src/itunes.ts";

test("日本区目录过滤演唱会、合并重复专辑、分批取完；含未发行专辑的那批缓存得更短", async () => {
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
      batches.push({ ids, cacheDays: options.cacheDays });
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
  assert.deepEqual(
    songs.map((t) => t.trackId),
    albums.map((a) => a.collectionId),
  );
  const upcoming = batches.find(({ ids }) => ids.includes("9"));
  const old = batches.filter((batch) => batch !== upcoming);
  assert.ok(old.length);
  assert.ok(old.every(({ cacheDays }) => cacheDays > upcoming.cacheDays));
});

test("单独限速的主机 429 后等一段时间再试，连续请求遵守它的间隔；其他主机不受影响", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const limit = { interval: 5, backoff: 20 };
  const times = [];
  const http = createHttp({
    interval: 0,
    hostLimits: { [itunesHost]: limit },
    sleep: async (ms) => {
      now += ms;
    },
    fetcher: async (url) => {
      times.push(now);
      return times.length === 1 || !url.includes(itunesHost)
        ? new Response("", { status: 429 })
        : Response.json([]);
    },
  });
  await http.json(`https://${itunesHost}/lookup?id=1`);
  await http.json(`https://${itunesHost}/lookup?id=2`);
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= limit.backoff);
  assert.ok(times[2] - times[1] >= limit.interval);

  await assert.rejects(http.json("https://songs.example/list"), /HTTP 429/);
  assert.equal(times.length, 4);
  assert.equal(times[3], times[2]);
});
