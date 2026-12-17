import assert from "node:assert/strict";

/** 使用真实 IndexedDB 和网页，控制增量返回的时机。 */
export async function checkCatalogSync(browser, origin, sample) {
  const page = await browser.newPage();
  const initial = {
    ...sample,
    epoch: "first",
    uploadersUpdatedAt: null,
    version: "9",
  };
  let complete = initial;
  const gate = Promise.withResolvers();
  let reads = 0;
  const versions = [];
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (u.pathname === "/api/library") {
      reads++;
      return route.fulfill({ json: complete });
    }
    if (u.pathname === "/api/library/delta") {
      versions.push(u.searchParams.get("since"));
      await gate.promise;
      return route.fulfill({
        json:
          complete.epoch === initial.epoch
            ? {
                mode: "delta",
                epoch: "first",
                version: "10",
                uploadersUpdatedAt: null,
                upsertedSongs: [{ ...sample.songs[0], title: "增量改名" }],
                removedSongIds: [],
                upsertedVideos: [],
                removedVideoIds: [],
                categories: null,
                uploaders: [],
              }
            : { mode: "reset", epoch: "second", version: "1" },
      });
    }
    if (u.pathname.startsWith("/api/"))
      return route.fulfill({ status: 401, json: { message: "未登录" } });
    return route.continue();
  });
  const cached = (version) =>
    page.waitForFunction(async (v) => {
      const { readCachedCatalog } =
        await import("/src/services/storage/catalog-cache.ts");
      return (await readCachedCatalog())?.version === v;
    }, version);
  const title = (value) =>
    page
      .locator("article[data-track-id] h2")
      .filter({ hasText: value })
      .first()
      .waitFor();
  try {
    await page.goto(origin);
    await cached("9");
    await Promise.all([
      page.waitForRequest(
        (req) => new URL(req.url()).pathname === "/api/library/delta",
      ),
      page.reload(),
    ]);
    await title(sample.songs[0].title);
    gate.resolve();
    await title("增量改名");
    await cached("10");
    await page.evaluate(async () => {
      const { useCatalogStore } =
        await import("/src/features/catalog/catalog-store.ts");
      await useCatalogStore().reload();
    });
    assert.deepEqual(versions, ["9", "10"]);
    assert.equal(reads, 1);
    // 模拟慢标签页的旧写入在新版本之后到达。
    await page.evaluate(async (old) => {
      const { cacheCatalog } =
        await import("/src/services/storage/catalog-cache.ts");
      await cacheCatalog(old);
    }, initial);
    complete = {
      ...initial,
      epoch: "second",
      version: "1",
      songs: [{ ...sample.songs[0], title: "重建曲库" }],
    };
    await page.reload();
    await title("重建曲库");
    await cached("1");
    assert.deepEqual(versions, ["9", "10", "10"]);
    assert.equal(reads, 2);
    // 本地快照损坏时，不使用里面的版本号请求增量。
    await page.evaluate(
      async (invalid) => {
        const { cacheCatalog } =
          await import("/src/services/storage/catalog-cache.ts");
        await cacheCatalog(invalid);
      },
      { ...complete, version: "2", videos: null },
    );
    await page.reload();
    await title("重建曲库");
    await cached("1");
    assert.deepEqual(versions, ["9", "10", "10"]);
    assert.equal(reads, 3);
    await page.addInitScript(() =>
      Object.defineProperty(window, "indexedDB", {
        get() {
          throw new Error("禁用存储");
        },
      }),
    );
    await page.reload();
    await title("重建曲库");
    assert.equal(reads, 4);
  } finally {
    gate.resolve();
    await page.close();
  }
}
