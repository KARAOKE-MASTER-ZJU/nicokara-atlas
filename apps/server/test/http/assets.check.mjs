import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

test("static responses cache built assets, revalidate pages and keep runtime settings and errors out of caches", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "atlas-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "assets"));
  await mkdir(path.join(root, "src"));
  for (const [file, body] of [
    ["index.html", "<title>Atlas</title>"],
    ["robots.txt", "User-agent: *"],
    ["assets/index-12345678.js", "export {};"],
    ["src/runtime-config.json", "{}"],
  ]) {
    await writeFile(path.join(root, file), body);
  }

  const app = createTestApp(null, { assetDirectory: root });
  t.after(() => app.close());
  for (const method of ["GET", "HEAD"]) {
    // 带哈希的静态文件缓存多久是部署配置，这里只要求它可长期缓存
    for (const [url, status, cacheControl] of [
      ["/", 200, "no-cache"],
      ["/review", 200, "no-cache"],
      ["/review/reported", 200, "no-cache"],
      ["/robots.txt", 200, "no-cache"],
      ["/assets/index-12345678.js", 200, /^max-age=[1-9]\d*$/],
      ["/src/runtime-config.json", 200, "no-store"],
      ["/assets/removed.js", 404, "no-store"],
      ["/assets/", 200, "no-cache"],
      ["/api/" + encodeURIComponent("不存在"), 404, "no-store"],
    ]) {
      const response = await app.inject({ method, url });
      assert.equal(response.statusCode, status, `${method} ${url}`);
      if (url.startsWith("/review")) {
        assert.match(response.headers["content-type"], /text\/html/);
        assert.equal(
          response.body,
          method === "GET" ? "<title>Atlas</title>" : "",
        );
      }
      const value = response.headers["cache-control"];
      if (cacheControl instanceof RegExp)
        assert.match(value, cacheControl, `${method} ${url}`);
      else assert.equal(value, cacheControl, `${method} ${url}`);
    }
  }
});
