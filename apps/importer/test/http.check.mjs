import test from "node:test";
import assert from "node:assert/strict";
import { createAtlas } from "../src/atlas.ts";
import { createHttp } from "../src/http.ts";

test("采集请求前两次连接失败，第三次取得结果，每次请求都遵守间隔", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const interval = 5;
  const starts = [];
  const http = createHttp({
    interval,
    sleep: async (ms) => {
      now += ms;
    },
    fetcher: async () => {
      starts.push(now);
      if (starts.length < 3) throw new TypeError("fetch failed");
      return Response.json(["歌"]);
    },
  });
  assert.deepEqual(await http.json("https://songs.example/list"), ["歌"]);
  assert.equal(starts.length, 3);
  assert.ok(starts.slice(1).every((time, i) => time - starts[i] >= interval));
});

test("采集连续三次连接失败，报最后一次的主机名和各地址失败的原因", async () => {
  let calls = 0;
  const http = createHttp({
    interval: 0,
    fetcher: async () => {
      if (++calls < 3) throw new DOMException("timeout", "TimeoutError");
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
  assert.equal(calls, 3);
});

test("采集遇到拦截页或 HTTP 错误时只发一次请求", async () => {
  const url = "https://songs.example/list";
  for (const [status, body, message] of [
    [200, "captcha", `被拦截：${url} HTTP 200`],
    [500, "upstream error", `${url} HTTP 500：upstream error`],
  ]) {
    let calls = 0;
    const http = createHttp({
      interval: 0,
      fetcher: async () => {
        calls++;
        return new Response(body, { status });
      },
    });
    await assert.rejects(http.json(url), { message });
    assert.equal(calls, 1);
  }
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
