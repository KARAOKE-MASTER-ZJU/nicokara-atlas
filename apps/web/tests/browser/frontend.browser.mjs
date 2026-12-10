import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.env.NICOKARA_API_UPSTREAM = "";
process.env.NICOKARA_ALLOW_REMOTE_API = "false";
const vite = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0 },
});

await vite.listen();
let browser;
try {
  browser = await chromium.launch();
  const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
  const page = await browser.newPage({
    viewport: { width: 960, height: 844 },
    reducedMotion: "reduce",
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin + "/");
  const query = page.getByRole("combobox", { name: "搜索歌曲或资源" });
  const song = await page
    .locator("article[data-track-id] h2")
    .first()
    .textContent();
  assert(song);
  await query.fill(song.trim());
  await page
    .getByRole("heading", { name: song.trim(), exact: true })
    .first()
    .waitFor();
  await query.fill("示例");
  const popup = page.getByRole("listbox", { name: "搜索候选" });
  await popup.waitFor();
  assert.equal(await query.getAttribute("aria-activedescendant"), null);
  await query.press("Enter");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await query.inputValue(), "示例");
  await page.locator("[data-track-id=s_sample_02]").waitFor();

  await query.press("ArrowDown");
  assert(await query.evaluate((el) => document.activeElement === el));
  await query.press("ArrowUp");
  assert.equal(await query.getAttribute("aria-activedescendant"), null);
  await query.press("ArrowDown");
  await query.press("Enter");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await query.inputValue(), "up:示例UP主 ");
  await page
    .locator("[data-track-id=s_sample_02]")
    .waitFor({ state: "hidden" });
  await page.locator("[data-track-id=s_sample_01]").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await query.fill("夜空 企划 约定");
  await query.evaluate((input) => input.setSelectionRange(4, 4));
  const choice = popup.getByRole("option", { name: "示例企划 A", exact: true });
  await choice.waitFor();
  const row = await page.locator(".catalog-search-row:visible").boundingBox();
  const panel = await popup.boundingBox();
  assert(
    row &&
      panel &&
      Math.abs(row.x - panel.x) < 1 &&
      Math.abs(row.width - panel.width) < 1,
  );
  await choice.click();
  assert.equal(await query.inputValue(), '夜空 cat:"示例企划 A" 约定');
  assert(
    await query.evaluate(
      (el) =>
        document.activeElement === el &&
        el.selectionStart === el.value.indexOf("约定"),
    ),
  );
  await query.fill("企划");
  await popup.waitFor();
  await query.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await query.inputValue(), "企划");
  await query.clear();
  await page.setViewportSize({ width: 960, height: 844 });
  const trigger = page.locator("[data-open-filters=catalog]");
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "曲库筛选" });
  const sidebar = page.getByRole("complementary", { name: "曲库筛选" });
  await drawer.waitFor();
  await sidebar.getByRole("tab", { name: /分类/ }).click();
  const first = sidebar.getByRole("checkbox").first();
  const label = await first.getAttribute("data-filter");
  await first.check();
  await page.setViewportSize({ width: 961, height: 844 });
  await drawer.waitFor({ state: "hidden" });
  const check = sidebar.locator("[data-filter=" + JSON.stringify(label) + "]");
  assert((await check.isVisible()) && (await check.isChecked()));
  await page.setViewportSize({ width: 960, height: 844 });
  await trigger.click();
  assert(await check.isChecked());
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );

  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto(origin + "/tests/fixtures/vue-dialog.html");
  const opener = page.getByRole("button", { name: "打开普通弹窗" });
  const modal = page.getByRole("dialog", { name: "编辑面板" });
  const close = modal.getByRole("button", { name: "关闭弹窗" });
  await opener.click();
  await modal.waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert(await opener.evaluate((el) => document.activeElement === el));
  await opener.click();
  await modal.waitFor();
  await page.mouse.click(5, 5);
  await modal.waitFor({ state: "hidden" });
  await opener.click();
  await modal.getByRole("textbox", { name: "草稿" }).fill("未保存的内容");
  await page.mouse.click(5, 5);
  await page.keyboard.press("Escape");
  assert.equal(
    await modal.getByRole("textbox", { name: "草稿" }).inputValue(),
    "未保存的内容",
  );
  await modal.getByRole("button", { name: "开始提交" }).click();
  assert(await close.isDisabled());
  await page.keyboard.press("Escape");
  assert(await modal.isVisible());
  await modal.getByRole("button", { name: "结束提交" }).click();
  await close.click();
  await modal.waitFor({ state: "hidden" });
  const ask = page.getByRole("button", { name: "打开删除确认" });
  const confirm = page.getByRole("dialog", { name: "删除确认" });
  const cancel = confirm.getByRole("button", { name: "取消", exact: true });
  await ask.click();
  await confirm.waitFor();
  assert(await cancel.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  assert(await confirm.isVisible());
  assert.equal(await page.getByRole("status").textContent(), "");
  await cancel.click();
  await confirm.waitFor({ state: "hidden" });
  await page.getByText("已取消", { exact: true }).waitFor();
  await ask.click();
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByText("已删除", { exact: true }).waitFor();

  // 添加资源分两步：收录后资源已入库但都不挂歌，第二步由用户决定挂哪首
  const stamp = "2026-01-01T00:00:00.000Z";
  const sampleSong = (id, artist) => ({
    id,
    title: "示例之歌",
    artists: [artist],
  });
  const collected = [
    {
      bvid: "BV1ab411c7m1",
      cid: 101,
      page: 2,
      status: "created",
      id: "v_new_01",
      title: "示例之歌 Off Vocal – 示例合集",
      multipart: true,
      updatedAt: stamp,
      suggestedSongId: "s_sample_01",
      candidates: [
        sampleSong("s_sample_01", "示例乐队"),
        sampleSong("s_sample_02", "另一位歌手"),
      ],
    },
    {
      bvid: "BV1ab411c7m2",
      cid: 102,
      page: 1,
      status: "created",
      id: "v_new_02",
      title: "曲库里搜不到标题的卡拉OK",
      multipart: false,
      updatedAt: stamp,
      suggestedSongId: null,
      candidates: [],
    },
    {
      bvid: "BV1ab411c7m3",
      cid: 103,
      page: 1,
      status: "exists",
      id: "v_new_03",
      title: "晨光 KTV",
      multipart: false,
    },
    {
      bvid: "BV1ab411c7m4",
      cid: 104,
      page: 1,
      status: "rejected",
      id: "v_new_04",
      title: "游戏实况",
      multipart: false,
    },
    { link: "BV1ab411c7m5", status: "failed", message: "视频不存在或已下架" },
  ];
  const saved = [];
  await page.route("**/api/submissions", (route) =>
    route.fulfill({ json: { results: collected } }),
  );
  await page.route("**/api/changes", (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ json: { records: [] } });
  });
  await page.setViewportSize({ width: 960, height: 844 });
  await page.goto(origin + "/tests/fixtures/add-resources.html");
  const linking = page.getByRole("dialog", { name: "关联歌曲" });
  const collect = async () => {
    await page.getByRole("button", { name: "打开添加" }).click();
    const adding = page.getByRole("dialog", { name: "添加" });
    await adding.getByRole("textbox").fill("BV1ab411c7m1");
    await adding.getByRole("button", { name: "收录", exact: true }).click();
    await linking.waitFor();
  };
  await collect();
  const added = linking.locator("[data-status=created]");
  const matched = added.nth(0),
    unmatched = added.nth(1);
  const chosen = (row) => row.getByRole("button", { pressed: true });
  await matched.getByText("P2", { exact: true }).waitFor();
  // 程序建议的歌只是预先选中
  assert.match(await chosen(matched).textContent(), /示例乐队/);
  assert.equal(await chosen(unmatched).count(), 0);
  for (const status of ["exists", "rejected", "failed"])
    assert.equal(
      await linking
        .locator("[data-status=" + status + "]")
        .getByRole("button")
        .count(),
      0,
    );
  const link = linking.getByRole("button", { name: /^关联/ });
  assert.equal((await link.textContent()).trim(), "关联 (1)");
  // 再点一次已选中的候选就是不挂
  await chosen(matched).click();
  assert.equal((await link.textContent()).trim(), "关联 (0)");
  assert(await link.isDisabled());
  await matched.getByRole("button", { name: /另一位歌手/ }).click();
  assert.match(await chosen(matched).textContent(), /另一位歌手/);

  // 候选里没有想要的歌：在已加载的曲库里搜
  const other = unmatched.getByRole("button", { name: "其他歌曲" });
  const finder = unmatched.getByRole("textbox", { name: "搜索其他歌曲" });
  await other.click();
  assert(await finder.evaluate((el) => document.activeElement === el));
  await finder.fill("曲库里没有这首");
  await unmatched.getByText("没有找到匹配的歌曲").waitFor();
  await finder.press("Escape");
  await finder.waitFor({ state: "hidden" });
  assert(await linking.isVisible());
  await other.click();
  await finder.fill("夜空");
  await unmatched.getByRole("button", { name: /夜空的约定/ }).click();
  await finder.waitFor({ state: "hidden" });
  assert.match(await chosen(unmatched).textContent(), /夜空的约定/);
  assert.equal((await link.textContent()).trim(), "关联 (2)");

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await linking.boundingBox();
  assert(
    narrow &&
      narrow.x >= 0 &&
      narrow.x + narrow.width <= 390 &&
      (await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      )),
  );
  await page.setViewportSize({ width: 960, height: 844 });

  // 选歌不写库，点「关联」才一次写入选了歌的资源
  assert.equal(saved.length, 0);
  await link.click();
  await linking.waitFor({ state: "hidden" });
  assert.deepEqual(saved, [
    {
      changes: [
        {
          type: "video.update",
          id: "v_new_01",
          expected: stamp,
          data: { songId: "s_sample_02" },
        },
        {
          type: "video.update",
          id: "v_new_02",
          expected: stamp,
          data: { songId: "s_sample_03" },
        },
      ],
    },
  ]);
  await page.getByText("已关联 2 个资源", { exact: true }).waitFor();

  // 不想挂歌时直接关掉：预先选中的建议不会被写入
  await collect();
  await linking.getByRole("button", { name: "关闭弹窗" }).click();
  await linking.waitFor({ state: "hidden" });
  assert.equal(saved.length, 1);
  console.log(
    "Root catalog, dialog and add-resources contracts passed: explicit and passive dismissal, draft and pending protection, focus and safe confirmation, songs linked only on request.",
  );
} finally {
  await browser?.close();
  await vite.close();
}
