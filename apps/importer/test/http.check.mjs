import test from "node:test";
import assert from "node:assert/strict";
import { createAtlas } from "../src/atlas.ts";
import { createHttp } from "../src/http.ts";

test("采集源站连接失败时，报错带上主机名和各地址失败的原因", async () => {
  const http = createHttp({
    fetcher: async () => {
      throw new TypeError("fetch failed", {
        cause: new AggregateError([
          Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }),
          Object.assign(new Error("connect ENETUNREACH"), {
            code: "ENETUNREACH",
          }),
        ]),
      });
    },
  });
  await assert.rejects(http.json("https://songs.example/list?type=music"), {
    message: "连不上 songs.example：连接超时、网络不可达",
  });
});

test("向本站读取已收歌曲时，请求超时会写明主机名", async () => {
  const atlas = createAtlas({
    url: "https://atlas.example",
    key: "test",
    fetcher: async () => {
      throw new DOMException(
        "The operation was aborted due to timeout",
        "TimeoutError",
      );
    },
  });
  await assert.rejects(atlas.known("imas:"), {
    message: "连不上 atlas.example：请求超时",
  });
});
