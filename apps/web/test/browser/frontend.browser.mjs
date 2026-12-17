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
  await page.goto(origin + "/test/fixtures/vue-dialog.html");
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
  await page.route("**/api/submissions", (route) => {
    assert.equal(route.request().postDataJSON().reviewed, true);
    return route.fulfill({ json: { results: collected } });
  });
  await page.route("**/api/changes", (route) => {
    saved.push(route.request().postDataJSON());
    return route.fulfill({ json: { records: [] } });
  });
  await page.setViewportSize({ width: 960, height: 844 });
  await page.goto(origin + "/test/fixtures/add-resources.html");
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
  // 写完就关弹窗、出提示，曲库在后台重新读取，不等它
  let releaseLibrary;
  const libraryHeld = new Promise((resolve) => (releaseLibrary = resolve));
  let libraryReloads = 0;
  await page.route("**/sample-library.json*", async (route) => {
    libraryReloads++;
    await libraryHeld;
    await route.fallback();
  });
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
  assert.equal(libraryReloads, 1);
  releaseLibrary();
  await page.unroute("**/sample-library.json*");

  // 不想挂歌时直接关掉：预先选中的建议不会被写入
  await collect();
  await linking.getByRole("button", { name: "关闭弹窗" }).click();
  await linking.waitFor({ state: "hidden" });
  assert.equal(saved.length, 1);
  // B 站绑定界面与权限引导：未绑定不预拉报错/不显审核，点添加进绑定并在成功后接续，解绑后审核入口消失
  const bindPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  let sessionUser = {
    username: "haruka",
    role: "user",
    bilibili_mid: null,
    bilibili_name: null,
  };
  let reportsRequests = 0;
  let reviewTotal = 0;
  let libraryRequests = 0;
  let sessionRequests = 0;
  let challengeMids = [];
  let verifyAttempts = 0;
  let verifyMode = "missing-then-ok";
  let unbindCount = 0;
  let forceBindRequired = false;
  const roleWrites = [];

  const sampleLibrary = {
    version: "2",
    categories: [],
    uploaders: [{ mid: 12345678, name: "星野奏" }],
    songs: [
      {
        id: "s_bind_01",
        title: "星光之夜",
        artists: ["星野奏"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
    ],
    videos: [
      {
        id: "v_bind_01",
        songId: "s_bind_01",
        bvid: "BV1xx411c7m1",
        cid: 1,
        page: 1,
        title: "星光之夜 KTV",
        partTitle: "",
        uploaderMid: 12345678,
        duration: 210,
        vocal: "off",
        available: true,
        priority: 0,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
    ],
  };

  await bindPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library") {
      libraryRequests++;
      return route.fulfill({ json: sampleLibrary });
    }
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/status")
      return route.fulfill({
        json: {
          catalog: {
            songs: 1,
            videos: 1,
            unreviewed: 0,
            pending: 0,
            reported: 0,
            reviewTotal,
            rejected: 0,
          },
          subscriptions: { total: 0, enabled: 0, failed: 0 },
          recentRuns: [],
        },
      });
    if (url.pathname === "/api/reports") {
      if (route.request().method() === "POST") {
        reviewTotal++;
        return route.fulfill({ json: { success: true } });
      }
      reportsRequests++;
      return route.fulfill({ json: [] });
    }
    if (url.pathname === "/api/users/session") {
      sessionRequests++;
      if (!sessionUser)
        return route.fulfill({
          status: 401,
          json: { message: "请先登录" },
        });
      return route.fulfill({ json: sessionUser });
    }
    if (url.pathname === "/api/users/bilibili/challenge") {
      const body = route.request().postDataJSON();
      challengeMids.push(body?.mid);
      return route.fulfill({
        json: {
          code: "nk-7f3a9c",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        },
      });
    }
    if (url.pathname === "/api/users/bilibili/verify") {
      verifyAttempts++;
      if (verifyMode === "missing-then-ok" && verifyAttempts === 1)
        return route.fulfill({
          status: 400,
          json: {
            code: "BILIBILI_CODE_MISSING",
            message: "签名中未检测到验证码，请确认已保存并稍后重试",
          },
        });
      if (verifyMode === "level")
        return route.fulfill({
          status: 403,
          json: {
            code: "BILIBILI_LEVEL",
            message: "B 站账号等级不足，需达到 Lv.3",
          },
        });
      if (verifyMode === "expired")
        return route.fulfill({
          status: 400,
          json: {
            code: "BILIBILI_NO_CHALLENGE",
            message: "验证码已失效，请重新获取",
          },
        });
      sessionUser = {
        ...sessionUser,
        bilibili_mid: "12345678",
        bilibili_name: "星野奏",
      };
      return route.fulfill({
        json: { bilibili_mid: "12345678", bilibili_name: "星野奏" },
      });
    }
    if (
      url.pathname === "/api/users/bilibili" &&
      route.request().method() === "DELETE"
    ) {
      unbindCount++;
      sessionUser = { ...sessionUser, bilibili_mid: null, bilibili_name: null };
      return route.fulfill({
        json: { bilibili_mid: null, bilibili_name: null },
      });
    }
    if (url.pathname === "/api/submissions" && forceBindRequired) {
      sessionUser = { ...sessionUser, bilibili_mid: null, bilibili_name: null };
      return route.fulfill({
        status: 403,
        json: {
          code: "BILIBILI_BIND_REQUIRED",
          message: "请先绑定 B 站账号后再编辑曲库",
        },
      });
    }
    if (
      url.pathname === "/api/admin/users/u-1" &&
      route.request().method() === "PATCH"
    ) {
      const body = route.request().postDataJSON();
      roleWrites.push(body);
      return route.fulfill({
        json: { id: "u-1", username: "mika_ktv", role: body.role },
      });
    }
    if (url.pathname === "/api/admin/users") {
      const mikaRole = roleWrites.at(-1)?.role ?? "user";
      return route.fulfill({
        json: {
          users: [
            {
              id: "u-1",
              username: "mika_ktv",
              createdAt: "2026-11-05T00:00:00.000Z",
              role: mikaRole,
              disabled: false,
              bilibiliMid: "38192041",
              bilibiliName: "美嘉唱K",
              bilibiliHistoryMids: ["10293847"],
              changes: 12,
              songs: 1,
              videos: 3,
              excluded: 0,
              throttled: false,
            },
            {
              id: "u-2",
              username: "listener_a",
              createdAt: "2026-12-08T00:00:00.000Z",
              role: "user",
              disabled: false,
              bilibiliMid: null,
              bilibiliName: null,
              bilibiliHistoryMids: [],
              changes: 0,
              songs: 0,
              videos: 0,
              excluded: 0,
              throttled: false,
            },
          ],
          total: 2,
          page: 1,
          pageSize: 20,
          counts: {
            all: 2,
            trusted: 0,
            user: 1 + Number(mikaRole === "user"),
            admin: Number(mikaRole === "admin"),
            disabled: 0,
          },
        },
      });
    }
    return route.continue();
  });

  // 游客点「报错」先弹登录窗，不打开报错窗
  const initialUser = sessionUser;
  sessionUser = null;
  await bindPage.goto(origin + "/");
  await bindPage.locator("article[data-track-id=s_bind_01]").waitFor();
  await bindPage.locator("[data-toggle-resources=s_bind_01]").click();
  await bindPage.locator("[data-report-video=v_bind_01]").click();
  const loginDialog = bindPage.getByRole("dialog", { name: "用户登录" });
  await loginDialog.waitFor();
  assert.equal(await bindPage.locator("[data-report-dialog]").count(), 0);
  await loginDialog.getByRole("button", { name: "关闭弹窗" }).click();
  await loginDialog.waitFor({ state: "hidden" });

  // 已登录未绑定普通账号点「报错」直接打开报错窗
  sessionUser = initialUser;
  await bindPage.goto(origin + "/");
  await bindPage.locator("[data-account]").getByText("haruka").waitFor();
  await bindPage.locator("article[data-track-id=s_bind_01]").waitFor();
  assert.equal(await bindPage.getByText(/曲库未能载入/).count(), 0);
  assert.equal(await bindPage.getByText(/收藏同步失败/).count(), 0);
  assert.equal(reportsRequests, 0);
  assert.equal(await bindPage.locator("[data-page=review]").count(), 0);
  assert.equal(
    await bindPage.locator("[data-find-resources=s_bind_01]").count(),
    0,
  );
  await bindPage.locator("[data-toggle-resources=s_bind_01]").click();
  await bindPage.locator("[data-report-video=v_bind_01]").click();
  const reportDialog = bindPage.getByRole("dialog", { name: "报错" });
  await reportDialog.waitFor();
  await reportDialog.getByRole("button", { name: "关闭弹窗" }).click();
  await reportDialog.waitFor({ state: "hidden" });

  // 点歌曲卡片头部的空白处也能收起、展开资源
  const bindToggle = bindPage.locator("[data-toggle-resources=s_bind_01]");
  const bindInfo = bindPage.locator(
    "article[data-track-id=s_bind_01] .track-info",
  );
  const blank = async () => {
    const box = await bindInfo.boundingBox();
    await bindInfo.click({ position: { x: box.width - 4, y: 4 } });
  };
  assert.equal(await bindToggle.getAttribute("aria-expanded"), "true");
  await blank();
  assert.equal(await bindToggle.getAttribute("aria-expanded"), "false");
  await blank();
  assert.equal(await bindToggle.getAttribute("aria-expanded"), "true");
  await bindToggle.click();
  assert.equal(await bindToggle.getAttribute("aria-expanded"), "false");
  await bindToggle.click();

  // 未绑定点「添加」→ 弹绑定窗 → 空间链接提取 UID → 首次未见验证码保留原码 → 第二次成功 → 接续打开「添加」
  await bindPage.locator("[data-add-resources]").click();
  const bindDialog = bindPage.getByRole("dialog", { name: "绑定 B 站" });
  await bindDialog.waitFor();
  await bindDialog.getByText("绑定 B 站账号后即可添加资源").waitFor();
  await bindDialog
    .getByLabel("B 站 UID")
    .fill("https://space.bilibili.com/12345678?spm_id_from=333");
  await bindDialog.locator("[data-bind-challenge]").click();
  assert.deepEqual(challengeMids, ["12345678"]);
  assert.equal(
    (await bindDialog.locator("[data-bind-code]").textContent())?.trim(),
    "nk-7f3a9c",
  );
  await bindDialog.locator("[data-bind-verify]").click();
  await bindDialog
    .getByText("签名中未检测到验证码，请确认已保存并稍后重试")
    .waitFor();
  assert.equal(
    (await bindDialog.locator("[data-bind-code]").textContent())?.trim(),
    "nk-7f3a9c",
  );
  await bindDialog.locator("[data-bind-verify]").click();
  await bindDialog.locator("[data-bind-success]").getByText("星野奏").waitFor();
  const continueAdd = bindDialog.locator("[data-bind-done]");
  assert.equal((await continueAdd.textContent())?.trim(), "继续添加");
  await continueAdd.click();
  await bindDialog.waitFor({ state: "hidden" });
  const addDialog = bindPage.getByRole("dialog", { name: "添加" });
  await addDialog.waitFor();
  await bindPage.locator("[data-page=review]").waitFor();
  await bindPage.locator("[data-find-resources=s_bind_01]").waitFor();
  assert.equal(reportsRequests, 0, "审核角标不再预拉报错列表");

  // 服务端返回 BILIBILI_BIND_REQUIRED（跨标签页解绑后状态过期）→ 刷新会话并弹出绑定窗
  forceBindRequired = true;
  const beforeSession = sessionRequests;
  await addDialog.getByRole("textbox").fill("BV1ab411c7m1");
  await addDialog.getByRole("button", { name: "收录", exact: true }).click();
  await bindDialog.waitFor();
  assert(sessionRequests > beforeSession);
  await bindDialog.getByRole("button", { name: "关闭弹窗" }).click();
  await bindDialog.waitFor({ state: "hidden" });
  await addDialog.getByRole("button", { name: "关闭弹窗" }).click();
  await addDialog.waitFor({ state: "hidden" });
  await bindPage.locator("[data-page=review]").waitFor({ state: "hidden" });
  forceBindRequired = false;

  // 账号弹窗绑定：验证等级不够（主按钮变「换个 UID」）与验证码过期（主按钮变「重新获取验证码」），随后成功并解绑
  await bindPage.locator("[data-account]").click();
  const accountDialog = bindPage.getByRole("dialog", { name: "haruka" });
  await accountDialog.waitFor();
  await accountDialog.locator("[data-bilibili-bind]").click();
  await bindDialog.waitFor();
  verifyMode = "level";
  await bindDialog.getByLabel("B 站 UID").fill("12345678");
  await bindDialog.locator("[data-bind-challenge]").click();
  await bindDialog.locator("[data-bind-verify]").click();
  await bindDialog.getByText("B 站账号等级不足，需达到 Lv.3").waitFor();
  assert.equal(await bindDialog.locator("[data-bind-code]").count(), 0);
  await bindDialog
    .getByRole("button", { name: "换个 UID", exact: true })
    .click();
  verifyMode = "expired";
  await bindDialog.locator("[data-bind-challenge]").click();
  await bindDialog.locator("[data-bind-verify]").click();
  await bindDialog.getByText("验证码已失效，请重新获取").waitFor();
  verifyMode = "ok";
  await bindDialog.locator("[data-bind-retry-challenge]").click();
  await bindDialog.locator("[data-bind-verify]").click();
  await bindDialog.locator("[data-bind-done]").click();
  await bindDialog.waitFor({ state: "hidden" });
  await bindPage.locator("[data-page=review]").waitFor();
  await bindPage.locator("[data-find-resources=s_bind_01]").waitFor();

  // 报错提交后不重下曲库，审核页标签数字就地加一
  const libraryBeforeReport = libraryRequests;
  const toggleBtn = bindPage.locator("[data-toggle-resources=s_bind_01]");
  if ((await toggleBtn.getAttribute("aria-expanded")) !== "true")
    await toggleBtn.click();
  await bindPage.locator("[data-report-video=v_bind_01]").click();
  await reportDialog.waitFor();
  await reportDialog.locator('select[name="kind"]').selectOption("wrong_song");
  await reportDialog
    .getByRole("button", { name: "提交报错", exact: true })
    .click();
  await reportDialog.waitFor({ state: "hidden" });
  await bindPage
    .locator("[data-page=review]")
    .getByText("1", { exact: true })
    .waitFor();
  assert.equal(libraryRequests, libraryBeforeReport);

  // 解绑确认 → 解绑后审核入口和「为这首歌找资源」同时消失
  await bindPage.locator("[data-account]").click();
  await accountDialog.waitFor();
  await accountDialog
    .locator("[data-bilibili-section]")
    .getByText("星野奏")
    .waitFor();
  await accountDialog.locator("[data-bilibili-unbind]").click();
  const unbindConfirm = bindPage.getByRole("dialog", { name: "解绑 B 站账号" });
  await unbindConfirm.waitFor();
  await unbindConfirm.getByText(/解绑后将无法编辑曲库/).waitFor();
  await unbindConfirm
    .getByRole("button", { name: "确认解绑", exact: true })
    .click();
  await unbindConfirm.waitFor({ state: "hidden" });
  assert.equal(unbindCount, 1);
  await bindPage.locator("[data-page=review]").waitFor({ state: "hidden" });
  await bindPage
    .locator("[data-find-resources=s_bind_01]")
    .waitFor({ state: "hidden" });
  assert.equal(await bindPage.getByText(/曲库未能载入/).count(), 0);
  assert.equal(await bindPage.getByText(/收藏同步失败/).count(), 0);

  // 管理员用户管理页：展示当前绑定与曾绑 UID、未绑定无多余行、停用弹窗用两句联动文案，390px 无横向溢出
  sessionUser = {
    username: "StarFX",
    role: "admin",
    bilibili_mid: null,
    bilibili_name: null,
  };
  await bindPage.goto(origin + "/");
  await bindPage.locator("[data-page=users]").click();
  const mikaRow = bindPage.locator("[data-user=mika_ktv]");
  await mikaRow
    .locator("[data-user-bilibili]")
    .getByText("美嘉唱K（38192041）")
    .waitFor();
  await mikaRow.locator("[data-user-bilibili]").getByText("10293847").waitFor();
  assert.equal(
    await bindPage
      .locator("[data-user=listener_a] [data-user-bilibili]")
      .count(),
    0,
  );
  await bindPage.setViewportSize({ width: 390, height: 844 });
  assert(
    await bindPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await mikaRow.locator("[data-user-menu=u-1]").click();
  await bindPage.locator("[data-disable-user]").click();
  const disableConfirm = bindPage.getByRole("dialog", { name: "停用账号" });
  await disableConfirm.waitFor();
  await disableConfirm
    .getByText(/绑定过的 B 站账号也不能再绑定其他账号/)
    .waitFor();
  await disableConfirm
    .getByRole("button", { name: "取消", exact: true })
    .click();

  // 管理员授权须明确确认。授予后当前行随刷新显示新角色，不能再从网页改动。
  const menuButton = mikaRow.locator("[data-user-menu]");
  const promoteItem = mikaRow.getByRole("menuitem", { name: "设为管理员" });
  const promoteDialog = bindPage.getByRole("dialog", { name: "设为管理员" });
  await menuButton.click();
  await promoteItem.click();
  await promoteDialog.getByText(/确认将 mika_ktv 设为管理员/).waitFor();
  assert(
    await bindPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await promoteDialog
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await promoteDialog.waitFor({ state: "hidden" });
  assert.deepEqual(roleWrites, []);

  await menuButton.click();
  await promoteItem.click();
  await promoteDialog
    .getByRole("button", { name: "设为管理员", exact: true })
    .click();
  await bindPage
    .getByText("已将「mika_ktv」设为管理员，对方刷新页面后生效", {
      exact: true,
    })
    .waitFor();
  await mikaRow.getByText("管理员", { exact: true }).waitFor();
  assert.deepEqual(roleWrites, [{ role: "admin" }]);
  assert.equal(await menuButton.count(), 0);
  await bindPage.close();

  // 五个管理/辅助页的 KeepAlive 保活、后台刷新、失败提示与换号清缓存
  const keepPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  let currentUser = {
    username: "adminA",
    role: "admin",
    bilibili_mid: null,
    bilibili_name: null,
  };
  let usersHold = null;
  let usersNextMode = "ok-a";
  let statusHold = null;

  const statusPayload = {
    generatedAt: stamp,
    service: { startedAt: stamp, readOnly: false, backgroundJobs: true },
    bilibili: {
      state: "ok",
      until: null,
      affected: [],
    },
    catalog: {
      songs: 1,
      videos: 3,
      recent: 1,
      pending: 1,
      unreviewed: 1,
      reported: 0,
      reviewTotal: 2,
      unavailable: 0,
      excluded: 0,
      dueForCheck: 0,
    },
    running: [],
    queuedSubscriptions: [],
    availability: { pausedUntil: null, nextAt: null },
    nextSubscription: null,
    recent: [],
    editors: [],
  };
  const longRunVideos = [
    {
      id: "v_long_title",
      bvid: "BV1Lt411x7aa",
      page: 1,
      title:
        "【KTV字幕 麻枝准，再见了】一番の宝物（Yui final ver）『Angel Beats! IN | LiSA | 2MV』".repeat(
          3,
        ),
      partTitle: "1 由依 on vocal",
      status: "pending",
      available: true,
      songTitle: null,
      songArtists: null,
    },
  ];
  const reviewLibrary = {
    ...sampleLibrary,
    videos: [
      ...sampleLibrary.videos,
      {
        id: "v_unrev_1",
        songId: "s_bind_01",
        bvid: "BV1xx411c7m2",
        cid: 2,
        page: 1,
        title: "待审核 KTV",
        partTitle: "",
        uploaderMid: 12345678,
        durationSec: 180,
        vocal: "unknown",
        available: true,
        priority: 0,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_pend_1",
        songId: null,
        bvid: "BV1xx411c7m3",
        cid: 3,
        page: 1,
        title: "待入库视频",
        partTitle: "",
        uploaderMid: 12345678,
        duration: 180,
        vocal: "unknown",
        available: true,
        priority: 0,
        status: "pending",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
    ],
  };

  const unreviewed = reviewLibrary.videos.find(
    (video) => video.id === "v_unrev_1",
  );
  reviewLibrary.videos.push(
    { ...unreviewed, id: "v_mark_approve", bvid: "BV1xx411c7m5", cid: 5 },
    {
      ...unreviewed,
      id: "v_unrev_2",
      bvid: "BV1xx411c7m4",
      cid: 4,
      vocal: "off",
    },
  );
  let openReports = reviewLibrary.videos
    .filter((video) => video.status === "unreviewed")
    .map(({ id }) => ({
      id: "report_" + id,
      videoId: id,
      kind: "wrong_vocal",
      note: "",
      createdAt: stamp,
    }));
  let libraryReads = 0,
    queueReads = 0;
  const archiveReads = [];
  const excludedSong = {
    ...sampleLibrary.songs[0],
    id: "s_archived",
    title: "排除歌曲",
    status: "excluded",
  };
  const candidateSong = {
    ...sampleLibrary.songs[0],
    id: "s_candidate",
    title: "待入库视频",
  };
  let holdFirstReject;
  const changeRequests = [];

  const makeUsersPage = (username) => ({
    users: [
      {
        id: "u-" + username,
        username,
        createdAt: "2026-11-05T00:00:00.000Z",
        role: "user",
        disabled: false,
        bilibiliMid: null,
        bilibiliName: null,
        bilibiliHistoryMids: [],
        changes: 3,
        songs: 1,
        videos: 1,
        excluded: 0,
        throttled: false,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
    counts: { all: 1, trusted: 0, user: 1, admin: 0, disabled: 0 },
  });

  await keepPage.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library") {
      libraryReads++;
      assert.ok(!url.searchParams.has("all"), "审核页使用专用队列");
      return route.fulfill({
        json: {
          ...sampleLibrary,
          songs: [...sampleLibrary.songs, candidateSong],
        },
      });
    }
    if (url.pathname === "/api/review/queue") {
      queueReads++;
      return route.fulfill({
        json: {
          version: "2",
          reports: openReports,
          excludedCounts: {
            songs: 1,
            videos: reviewLibrary.videos.filter((v) => v.status === "rejected")
              .length,
          },
          songs: sampleLibrary.songs,
          uploaders: sampleLibrary.uploaders,
          videos: reviewLibrary.videos.filter((v) =>
            ["pending", "unreviewed"].includes(v.status),
          ),
        },
      });
    }
    if (url.pathname === "/api/review/excluded") {
      const kind = url.searchParams.get("kind");
      const term = url.searchParams.get("q") || "";
      const after = url.searchParams.get("after");
      archiveReads.push([kind, term, after]);
      const found = reviewLibrary.videos.filter(
        (v) => v.status === "rejected" && v.title.includes(term),
      );
      return route.fulfill({
        json: {
          songs:
            kind === "song"
              ? [excludedSong].filter((s) => s.title.includes(term))
              : sampleLibrary.songs,
          videos:
            kind === "song" ? [] : after ? found.slice(1) : found.slice(0, 1),
          uploaders: kind === "song" ? [] : sampleLibrary.uploaders,
          nextCursor:
            kind === "video" && !after && found.length > 1
              ? "next-videos"
              : null,
        },
      });
    }
    if (url.pathname === "/api/changes") {
      const [change] = route.request().postDataJSON().changes;
      changeRequests.push(change);
      const first = change.id === "v_unrev_1";
      if (first && change.data.status === "rejected")
        await holdFirstReject.promise;
      const record = reviewLibrary.videos.find(
        (video) => video.id === change.id,
      );
      assert.equal(change.expected, record.updatedAt);
      Object.assign(record, change.data, { updatedAt: stamp + "-saved" });
      return route.fulfill({
        json: { version: first ? "3" : "4", records: [record] },
      });
    }
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports")
      return route.fulfill({ json: openReports });
    if (url.pathname === "/api/reports/resolve") {
      const { videoIds } = route.request().postDataJSON();
      const before = openReports.length;
      openReports = openReports.filter(
        (report) => !videoIds.includes(report.videoId),
      );
      return route.fulfill({ json: { closed: before - openReports.length } });
    }
    if (url.pathname === "/api/users/session")
      return currentUser
        ? route.fulfill({ json: currentUser })
        : route.fulfill({ status: 401, json: { message: "请先登录" } });
    if (url.pathname === "/api/users/logout") {
      currentUser = null;
      return route.fulfill({ json: { success: true } });
    }
    if (url.pathname === "/api/users/login") {
      const body = route.request().postDataJSON();
      currentUser = {
        username: body?.username || "adminB",
        role: "admin",
        bilibili_mid: null,
        bilibili_name: null,
      };
      return route.fulfill({ json: currentUser });
    }
    if (url.pathname === "/api/status") {
      if (statusHold) {
        const wait = statusHold;
        statusHold = null;
        await wait.promise;
      }
      return route.fulfill({ json: statusPayload });
    }
    if (url.pathname === "/api/status/runs/run_long")
      return route.fulfill({
        json: { run: statusPayload.recent[0], videos: longRunVideos },
      });
    if (url.pathname === "/api/admin/users") {
      if (usersHold) {
        const wait = usersHold;
        usersHold = null;
        await wait.promise;
      }
      if (usersNextMode === "fail")
        return route.fulfill({ status: 500, json: { message: "数据库繁忙" } });
      if (usersNextMode === "ok-updated")
        return route.fulfill({ json: makeUsersPage("mika_updated") });
      if (usersNextMode === "ok-b")
        return route.fulfill({ json: makeUsersPage("bob_user") });
      return route.fulfill({ json: makeUsersPage("mika_ktv") });
    }
    return route.continue();
  });

  const defer = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  await keepPage.goto(origin + "/");
  await keepPage.locator("[data-account]").getByText("adminA").waitFor();

  // 1. 首次进用户页载入 mika_ktv，打开行菜单，切走后按住刷新请求再切回：旧内容立刻可见、无「正在载入…」、原菜单已关闭
  await keepPage.locator("[data-page=users]").click();
  await keepPage.locator("[data-user=mika_ktv]").waitFor();
  await keepPage.locator("[data-user-menu=u-mika_ktv]").click();
  await keepPage.locator("[data-row-menu]").waitFor();
  await keepPage.locator("nav [data-page=library]").click();

  const holdFail = defer();
  usersHold = holdFail;
  usersNextMode = "fail";
  await keepPage.locator("[data-page=users]").click();
  await keepPage.locator("[data-user=mika_ktv]").waitFor();
  assert.equal(
    await keepPage.locator("[data-users-page] [data-skeleton]").count(),
    0,
  );
  assert.equal(await keepPage.getByText("正在载入…").count(), 0);
  assert.equal(await keepPage.locator("[data-row-menu]").count(), 0);

  // 2. 后台刷新失败：旧内容保留，顶部显示失败横条和重试；点重试后更新为新数据且横条消失
  holdFail.resolve();
  const usersError = keepPage
    .locator("[data-users-page] .load-error")
    .getByText(/刷新失败，当前显示上次载入的内容：数据库繁忙/);
  await usersError.waitFor();
  await keepPage.locator("[data-user=mika_ktv]").waitFor();
  usersNextMode = "ok-updated";
  await keepPage.locator("[data-users-page] .load-error button").click();
  await keepPage.locator("[data-user=mika_updated]").waitFor();
  assert.equal(
    await keepPage.locator("[data-users-page] .load-error").count(),
    0,
  );

  // 3. 审核页被 KeepAlive 保活后，从状态页点「待入库」仍切到待入库分类；切回状态页按住刷新时旧内容立刻可见
  await keepPage.locator("[data-page=review]").click();
  await keepPage
    .locator("[data-review-tab=unreviewed][aria-current=page]")
    .waitFor();
  // 逐条、批量处理报错后，原先未审核的资源回到待审核列表。
  await keepPage.locator("[data-review-tab=reported]").click();
  const reportedRow = keepPage.locator("[data-review-item=v_mark_approve]");
  await reportedRow
    .getByRole("button", { name: "已处理", exact: true })
    .click();
  await reportedRow.waitFor({ state: "detached" });
  assert.deepEqual(
    openReports.map((report) => report.videoId),
    ["v_unrev_1", "v_unrev_2"],
  );
  await keepPage.getByRole("checkbox", { name: "全选", exact: true }).check();
  await keepPage.getByRole("button", { name: "批量标为已处理" }).click();
  await keepPage.getByText("没有未处理的报错", { exact: true }).waitFor();
  assert.deepEqual(openReports, []);
  await keepPage.locator("[data-review-tab=unreviewed]").click();
  // 标人声后在原位置继续通过；重新进入标签才采用新的完整度顺序。
  const reviewRows = keepPage.locator("[data-review-item]");
  const rowOrder = () =>
    reviewRows.evaluateAll((rows) => rows.map((row) => row.dataset.reviewItem));
  const markVocal = async (id, value) => {
    await keepPage.locator(`[data-vocal-video=${id}]`).selectOption(value);
    await keepPage
      .locator(`[data-vocal-video=${id}][data-vocal=${value}]:enabled`)
      .waitFor();
  };
  await keepPage.locator("[data-approve-video=v_mark_approve]").waitFor();
  const initialOrder = ["v_mark_approve", "v_unrev_1", "v_unrev_2"];
  assert.deepEqual(await rowOrder(), initialOrder);
  await markVocal("v_mark_approve", "on");
  assert.deepEqual(await rowOrder(), initialOrder);
  await reviewRows
    .first()
    .getByRole("button", { name: "通过", exact: true })
    .click();
  await keepPage
    .locator("[data-review-item=v_mark_approve]")
    .waitFor({ state: "detached" });
  await markVocal("v_unrev_1", "off");
  assert.deepEqual(await rowOrder(), ["v_unrev_1", "v_unrev_2"]);
  await keepPage.locator("[data-review-tab=pending]").click();
  await keepPage.locator("[data-review-item=v_pend_1]").waitFor();
  await keepPage.locator("[data-review-tab=unreviewed]").click();
  await keepPage.locator("[data-review-item=v_unrev_2]").waitFor();
  assert.deepEqual(await rowOrder(), ["v_unrev_2", "v_unrev_1"]);

  // 第一条仍在保存时，第二条可以独立排除并先消失。
  const beforeReject = changeRequests.length;
  const firstReject = keepPage.locator("[data-reject-video=v_unrev_1]");
  const secondReject = keepPage.locator("[data-reject-video=v_unrev_2]");
  await firstReject.waitFor();
  const readsBeforeReview = libraryReads;
  holdFirstReject = defer();
  await firstReject.click();
  assert.ok(await firstReject.isDisabled());
  await secondReject.click();
  await secondReject.waitFor({ state: "detached" });
  assert.ok(await firstReject.isDisabled());
  holdFirstReject.resolve();
  await firstReject.waitFor({ state: "detached" });
  assert.deepEqual(
    changeRequests
      .slice(beforeReject)
      .map((change) => [change.id, change.data.status]),
    [
      ["v_unrev_1", "rejected"],
      ["v_unrev_2", "rejected"],
    ],
  );
  assert.equal(libraryReads, readsBeforeReview);
  assert.equal(queueReads, 1);
  assert.deepEqual(archiveReads, []);
  await keepPage.locator("[data-review-tab=rejected]").click();
  await keepPage.locator("[data-excluded-song=s_archived]").waitFor();
  await keepPage.getByRole("button", { name: "更多资源", exact: true }).click();
  await keepPage.locator("[data-restore-video=v_unrev_2]").waitFor();
  const searchExcluded = keepPage.getByRole("searchbox", {
    name: "搜索已排除标题",
  });
  await searchExcluded.fill("排除歌曲");
  await searchExcluded.press("Enter");
  await keepPage
    .locator("[data-restore-video=v_unrev_2]")
    .waitFor({ state: "detached" });
  await keepPage.locator("[data-excluded-song=s_archived]").waitFor();
  await searchExcluded.fill("");
  await searchExcluded.press("Enter");
  await keepPage.getByRole("button", { name: "更多资源", exact: true }).click();
  await keepPage.locator("[data-restore-video=v_unrev_2]").waitFor();
  const beforeRestoreReads = archiveReads.length;
  await keepPage.locator("[data-restore-video=v_unrev_2]").click();
  await keepPage
    .locator("[data-restore-video=v_unrev_2]")
    .waitFor({ state: "detached" });
  assert.equal(archiveReads.length, beforeRestoreReads);
  assert.ok(
    archiveReads.some(
      ([kind, query, after]) =>
        kind === "video" && !query && after === "next-videos",
    ),
  );
  assert.equal(queueReads, 1);
  await keepPage.locator("[data-review-tab=unreviewed]").click();
  await keepPage.locator("[data-approve-video=v_unrev_2]").waitFor();
  await keepPage.locator("[data-review-tab=pending]").click();
  await keepPage.locator("[data-attach-to=s_candidate]").waitFor();
  const pendingRow = keepPage.locator("[data-review-item=v_pend_1]");
  await pendingRow.getByRole("button", { name: "选择歌曲" }).click();
  await pendingRow
    .getByRole("textbox", { name: "搜索歌曲" })
    .fill("待入库视频");
  await pendingRow
    .locator(".search-results button")
    .filter({ hasText: "待入库视频" })
    .waitFor();
  assert.equal(libraryReads, readsBeforeReview);

  await keepPage.locator("[data-page=status]").click();
  await keepPage.locator("[data-review-link=pending]").waitFor();
  await keepPage.locator("[data-review-link=pending]").click();
  await keepPage
    .locator("[data-review-tab=pending][aria-current=page]")
    .waitFor();
  const holdStatus = defer();
  statusHold = holdStatus;
  await keepPage.locator("[data-page=status]").click();
  await keepPage.locator("[data-health=service]").waitFor();
  assert.equal(
    await keepPage.locator("[data-status-page] [data-skeleton]").count(),
    0,
  );
  holdStatus.resolve();

  // 状态页 B 站通道：正常与受限两态（不足 1 分钟显示秒数，满 1 分钟显示分钟；三项及以上写「等 N 项」）
  const biliTile = keepPage.locator("[data-health=bilibili]");
  const refreshStatus = keepPage.locator("[data-status-page] .refresh-mini");
  await biliTile.getByText("访问正常", { exact: true }).waitFor();
  await biliTile.getByText("未触发限流", { exact: true }).waitFor();

  // 状态页刷新时，导航栏审核角标与状态接口的最新数字保持同一份
  await keepPage
    .locator("[data-page=review]")
    .getByText("2", { exact: true })
    .waitFor();
  statusPayload.catalog.reviewTotal = 5;
  await refreshStatus.click();
  await keepPage
    .locator("[data-page=review]")
    .getByText("5", { exact: true })
    .waitFor();
  statusPayload.catalog.reviewTotal = 2;
  await refreshStatus.click();
  await keepPage
    .locator("[data-page=review]")
    .getByText("2", { exact: true })
    .waitFor();

  statusPayload.bilibili = {
    state: "limited",
    until: new Date(Date.now() + 20_000).toISOString(),
    affected: ["UP 主投稿列表"],
  };
  await refreshStatus.click();
  await biliTile.getByText("部分受限", { exact: true }).waitFor();
  await biliTile.getByText(/^UP 主投稿列表受限，约 \d+ 秒后恢复$/).waitFor();

  statusPayload.bilibili = {
    state: "limited",
    until: new Date(Date.now() + 180_000).toISOString(),
    affected: ["UP 主投稿列表", "搜索", "合集和收藏夹"],
  };
  await refreshStatus.click();
  await biliTile.getByText("部分受限", { exact: true }).waitFor();
  await biliTile
    .getByText(/^UP 主投稿列表、搜索等 3 项受限，约 \d+ 分钟后恢复$/)
    .waitFor();

  // 最近动态展开很长的资源标题时，收起按钮和时间仍在卡片里
  statusPayload.recent = [
    {
      id: "run_long",
      kind: "subscription",
      label: "红莲wind",
      status: "done",
      progress: { created: 1 },
      videoCount: 1,
      error: null,
      startedAt: stamp,
      updatedAt: stamp,
      finishedAt: stamp,
    },
  ];
  await refreshStatus.click();
  const longRun = keepPage.locator("[data-recent-run=run_long]");
  await longRun.locator(".run-toggle").click();
  await longRun.locator(".video-item").waitFor();
  const recentCard = await keepPage
    .locator("[data-recent]")
    .evaluate((el) => el.getBoundingClientRect().right);
  for (const part of [".run-toggle", ".recent-time", ".video-right"])
    assert(
      (await longRun
        .locator(part)
        .evaluate((el) => el.getBoundingClientRect().right)) <= recentCard,
      part,
    );
  statusPayload.recent = [];

  // 4. 退出并切换账号后清空 KeepAlive 缓存，新账号切进用户页时看不到上一个账号的 mika_updated
  await keepPage.locator("[data-account]").click();
  await keepPage.locator("[data-logout]").click();
  await keepPage.locator("[data-account]").getByText("登录").waitFor();
  await keepPage.locator("[data-account]").click();
  const loginDlg = keepPage.getByRole("dialog", { name: "用户登录" });
  await loginDlg.getByLabel("用户名").fill("adminB");
  await loginDlg.getByLabel("密码").fill("secret");
  await loginDlg.getByRole("button", { name: "登录", exact: true }).click();
  await keepPage.locator("[data-account]").getByText("adminB").waitFor();

  const holdB = defer();
  usersHold = holdB;
  usersNextMode = "ok-b";
  await keepPage.locator("[data-page=users]").click();
  await keepPage.locator("[data-users-page] [data-skeleton]").waitFor();
  assert.equal(await keepPage.locator("[data-user=mika_updated]").count(), 0);
  holdB.resolve();
  await keepPage.locator("[data-user=bob_user]").waitFor();
  // 页面和审核标签由 URL 表示，刷新、前进和后退按同一套权限进入。
  const atView = async (view, path) => {
    await keepPage.waitForURL(origin + path);
    await keepPage
      .locator(`nav [data-page=${view}][aria-current=page]`)
      .waitFor();
  };
  const atReviewTab = async (tab) => {
    await atView("review", "/review/" + tab);
    await keepPage
      .locator(`[data-review-tab=${tab}][aria-current=page]`)
      .waitFor();
  };
  await atView("users", "/users");
  await keepPage.reload();
  await keepPage.locator("[data-user=bob_user]").waitFor();
  await atView("users", "/users");
  await keepPage.locator("[data-page=status]").click();
  await atView("status", "/status");
  await keepPage.goBack();
  await atView("users", "/users");
  await keepPage.goForward();
  await atView("status", "/status");

  await keepPage.goto(origin + "/review/reported");
  await atReviewTab("reported");
  await keepPage.locator("[data-review-tab=rejected]").click();
  await atReviewTab("rejected");
  await keepPage.goBack();
  await atReviewTab("reported");
  await keepPage.goForward();
  await atReviewTab("rejected");

  // 取消后退保留草稿和原历史项，再次后退仍到达同一目的地。
  await keepPage.locator("nav [data-page=library]").click();
  await atView("library", "/");
  await keepPage.locator("article[data-track-id=s_bind_01]").waitFor();
  await keepPage.locator("[data-edit-mode]").click();
  await keepPage.locator("[data-edit-song-name=s_bind_01]").click();
  const draftTitle = keepPage.locator("[data-inline-editor] [name=songTitle]");
  await draftTitle.fill("未保存的曲名");
  await keepPage.evaluate(() => history.back());
  await keepPage.locator("[data-edit-stay]").click();
  await atView("library", "/");
  assert.equal(await draftTitle.inputValue(), "未保存的曲名");
  await keepPage.evaluate(() => history.back());
  await keepPage.locator("[data-edit-discard]").click();
  await atReviewTab("rejected");
  await keepPage.goForward();
  await atView("library", "/");

  await keepPage.goto(origin + "/review/unknown");
  await atView("library", "/");
  currentUser = {
    username: "member",
    role: "user",
    bilibili_mid: null,
    bilibili_name: null,
  };
  await keepPage.goto(origin + "/users");
  await atView("library", "/");
  assert.equal(await keepPage.locator("[data-users-page]").count(), 0);
  await keepPage.goto(origin + "/review/reported");
  await keepPage
    .getByRole("dialog", { name: "绑定 B 站", exact: true })
    .waitFor();
  await atView("library", "/");
  currentUser = null;
  await keepPage.goto(origin + "/import");
  await keepPage
    .getByRole("dialog", { name: "用户登录", exact: true })
    .waitFor();
  await atView("library", "/");
  assert.equal(await keepPage.locator("[data-import-page]").count(), 0);
  await keepPage.close();

  // 企划导入：三种状态、五栏明细、忽略/恢复（204）、预填新建歌曲带 externalRef、信息不全跳曲库
  const importPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const importLibrary = {
    version: "3",
    categories: [
      {
        id: "cat_bd",
        name: "BanG Dream!",
        aliases: [],
        parentId: null,
        position: 0,
        updatedAt: stamp,
      },
      {
        id: "cat_ag",
        name: "Afterglow",
        aliases: [],
        parentId: "cat_bd",
        position: 0,
        updatedAt: stamp,
      },
    ],
    uploaders: [{ mid: 12345678, name: "星野奏" }],
    songs: [
      ...sampleLibrary.songs,
      {
        id: "s_viva_01",
        title: "VIVA☆アクアリズム",
        artists: [],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
    ],
    videos: sampleLibrary.videos,
  };
  const ignoredRefs = new Set();
  const collectedRefs = new Set();
  const ignoreCalls = [];
  const restoreCalls = [];
  const createdChanges = [];
  let importSourcesReads = 0;
  let bandoriPreviewReads = 0;
  const ignoreHold = defer();
  const sourcePatchHold = defer();

  const bandoriAllReviews = [
    {
      kind: "missing_artist",
      ref: "bestdori:music:273",
      title: "[原曲] final phase",
      detail: "来源未标注演唱者，未自动收录",
      artists: [],
      aliases: ["final phase"],
      categories: [["BanG Dream!", "Afterglow"]],
      note: "https://bestdori.com/info/songs/273",
      actionable: true,
    },
    {
      kind: "missing_artist",
      ref: "bestdori:music:274",
      title: "Abracadabra",
      detail: "来源未标注演唱者，未自动收录",
      artists: [],
      aliases: [],
      categories: [["BanG Dream!"]],
      note: "https://bestdori.com/info/songs/274",
      actionable: true,
    },
    {
      kind: "missing_artist",
      ref: "bestdori:legacy:1",
      title: "旧格式只读项",
      detail: "旧目录记录",
      actionable: false,
    },
  ];

  const bandoriActiveReviews = () =>
    bandoriAllReviews.filter(
      (item) => !ignoredRefs.has(item.ref) && !collectedRefs.has(item.ref),
    );
  const bandoriIgnoredReviews = () =>
    bandoriAllReviews.filter(
      (item) => ignoredRefs.has(item.ref) && !collectedRefs.has(item.ref),
    );

  await importPage.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: importLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/workers") return route.fulfill({ json: [] });
    if (url.pathname === "/api/workers/jobs")
      return route.fulfill({ json: [] });
    if (url.pathname === "/api/import/sources") {
      importSourcesReads++;
      return route.fulfill({
        json: [
          {
            id: "lovelive",
            name: "LoveLive!",
            enabled: true,
            intervalHours: 168,
            autoImport: false,
            lastRequestedAt: stamp,
            latest: {
              id: "101",
              source: "lovelive",
              total: 1200,
              newSongs: 2,
              reviews: 1,
              failures: 0,
              status: "pending",
              result: null,
              receivedAt: stamp,
              decidedAt: null,
            },
          },
          {
            id: "bandori",
            name: "BanG Dream!",
            enabled: true,
            intervalHours: 168,
            autoImport: false,
            lastRequestedAt: stamp,
            latest: {
              id: "102",
              source: "bandori",
              total: 651,
              newSongs: 0,
              reviews: bandoriActiveReviews().length,
              failures: 0,
              status: "completed",
              result: null,
              receivedAt: stamp,
              decidedAt: stamp,
            },
          },
          {
            id: "imas",
            name: "偶像大师",
            enabled: true,
            intervalHours: 168,
            autoImport: false,
            lastRequestedAt: stamp,
            latest: {
              id: "103",
              source: "imas",
              total: 3200,
              newSongs: 0,
              reviews: 0,
              failures: 0,
              status: "completed",
              result: null,
              receivedAt: stamp,
              decidedAt: stamp,
            },
          },
        ],
      });
    }
    if (
      url.pathname === "/api/import/sources/lovelive" &&
      route.request().method() === "PATCH"
    ) {
      await sourcePatchHold.promise;
      return route.fulfill({ status: 500, json: { message: "计划更新失败" } });
    }
    if (
      url.pathname === "/api/import/sources/bandori" &&
      route.request().method() === "PATCH"
    ) {
      const body = route.request().postDataJSON();
      return route.fulfill({
        json: {
          id: "bandori",
          name: "BanG Dream!",
          enabled: body.enabled ?? true,
          intervalHours: body.intervalHours ?? 168,
          autoImport: body.autoImport ?? false,
          lastRequestedAt: stamp,
        },
      });
    }
    if (
      url.pathname === "/api/import/catalogs/101/discard" &&
      route.request().method() === "POST"
    ) {
      return route.fulfill({
        json: {
          id: "101",
          source: "lovelive",
          total: 1200,
          newSongs: 2,
          reviews: 1,
          failures: 0,
          status: "discarded",
          result: null,
          receivedAt: stamp,
          decidedAt: stamp,
        },
      });
    }
    if (url.pathname === "/api/import/catalogs/102") {
      bandoriPreviewReads++;
      return route.fulfill({
        json: {
          id: "102",
          source: "bandori",
          total: 651,
          newSongs: 0,
          status: "completed",
          result: null,
          receivedAt: stamp,
          decidedAt: stamp,
          songs: [],
          reviews: bandoriActiveReviews(),
          incomplete: [],
          automatic: [
            {
              kind: "type_conflict",
              ref: "bestdori:music:460",
              title: "優勝 feat.Afterglow",
              detail: "原创与翻唱分类冲突，已自动按规则归入翻唱",
            },
          ],
          ignored: bandoriIgnoredReviews(),
          failures: [],
        },
      });
    }
    if (url.pathname === "/api/import/catalogs/103")
      return route.fulfill({
        json: {
          id: "103",
          source: "imas",
          total: 3200,
          newSongs: 0,
          status: "completed",
          result: null,
          receivedAt: stamp,
          decidedAt: stamp,
          songs: [],
          reviews: [],
          incomplete: [
            {
              kind: "imported_without_artist",
              ref: "fujiwarahaji:song:3812",
              songId: "s_viva_01",
              title: "VIVA☆アクアリズム",
              detail: "来源未标注演唱者，已入库",
            },
            {
              kind: "imported_without_artist",
              ref: "fujiwarahaji:song:9999",
              songId: null,
              title: "尚未入库的缺演唱者曲",
              detail: "待导入",
            },
          ],
          automatic: [],
          ignored: [],
          failures: [],
        },
      });
    if (url.pathname === "/api/import/sources/bandori/ignored") {
      const body = route.request().postDataJSON();
      if (route.request().method() === "PUT") {
        ignoreCalls.push(body);
        if (body.ref === "bestdori:music:274") {
          await ignoreHold.promise;
          return route.fulfill({ status: 500, json: { message: "忽略失败" } });
        }
        ignoredRefs.add(body.ref);
        return route.fulfill({ status: 204, body: "" });
      }
      if (route.request().method() === "DELETE") {
        restoreCalls.push(body);
        ignoredRefs.delete(body.ref);
        return route.fulfill({ status: 204, body: "" });
      }
    }
    if (url.pathname === "/api/changes") {
      const body = route.request().postDataJSON();
      createdChanges.push(body);
      for (const change of body.changes ?? []) {
        if (change.type === "song.create" && change.data?.externalRef)
          collectedRefs.add(change.data.externalRef);
      }
      return route.fulfill({ json: { version: "4", records: [] } });
    }
    return route.continue();
  });

  await importPage.goto(origin + "/");
  await importPage.locator("[data-page=import]").click();

  // 三种企划状态：待确认新歌、零新歌有核对、全部处理完
  const llCard = importPage.locator("[data-source=lovelive]");
  const bdCard = importPage.locator("[data-source=bandori]");
  const imasCard = importPage.locator("[data-source=imas]");
  // 2 首新歌加 1 条没处理的核对项
  await llCard.getByText("待确认 3 首", { exact: true }).waitFor();
  assert.equal(await llCard.locator("[data-apply=lovelive]").count(), 1);
  await bdCard.getByText("待确认 3 首", { exact: true }).waitFor();
  assert.equal(await bdCard.locator("[data-apply=bandori]").count(), 0);
  assert.equal(await bdCard.locator("[data-discard=bandori]").count(), 0);
  await imasCard.locator("[data-preview=imas]").getByText("查看明细").waitFor();
  assert.equal(await imasCard.getByText(/待确认|需人工核对/).count(), 0);

  // 打开 BanG Dream 明细：五栏齐全、旧格式只读、忽略与恢复走 204 无报错
  await bdCard.locator("[data-preview=bandori]").click();
  await bdCard
    .locator("[data-preview-tab=reviews][aria-selected=true]")
    .waitFor();
  for (const tab of ["songs", "reviews", "incomplete", "automatic", "failures"])
    assert.equal(
      await bdCard.locator("[data-preview-tab=" + tab + "]").count(),
      1,
    );
  assert.equal(
    await bdCard
      .locator('[data-review-ref="bestdori:legacy:1"] button')
      .count(),
    0,
  );
  // 忽略按行锁定且本地移动不重下预览：连点两条不用等，第一条失败保持原样，第二条成功就地移入已忽略
  const sourcesBeforeActions = importSourcesReads;
  const previewBeforeActions = bandoriPreviewReads;
  const ignore274 = bdCard.locator('[data-ignore-ref="bestdori:music:274"]');
  const ignore273 = bdCard.locator('[data-ignore-ref="bestdori:music:273"]');
  await ignore274.click();
  assert(await ignore274.isDisabled());
  assert(!(await ignore273.isDisabled()));
  await ignore273.click();
  await bdCard
    .locator('[data-review-ref="bestdori:music:273"]')
    .waitFor({ state: "hidden" });
  await bdCard.getByText("待确认 2 首", { exact: true }).waitFor();
  await bdCard.getByText("已忽略 1 条", { exact: true }).waitFor();
  ignoreHold.resolve();
  await importPage.getByText("忽略失败", { exact: true }).waitFor();
  await bdCard.locator('[data-review-ref="bestdori:music:274"]').waitFor();
  assert.deepEqual(ignoreCalls, [
    { ref: "bestdori:music:274" },
    { ref: "bestdori:music:273" },
  ]);
  await bdCard.locator("[data-toggle-ignored=bandori]").click();
  await bdCard.locator('[data-restore-ref="bestdori:music:273"]').click();
  await bdCard.locator('[data-review-ref="bestdori:music:273"]').waitFor();
  await bdCard.getByText("待确认 3 首", { exact: true }).waitFor();
  assert.deepEqual(restoreCalls, [{ ref: "bestdori:music:273" }]);
  assert.equal(importSourcesReads, sourcesBeforeActions);
  assert.equal(bandoriPreviewReads, previewBeforeActions);

  // 企划开关按企划锁定且本地更新不重读：LoveLive 请求挂起时可直接切 BanG Dream；LoveLive 失败维持原状
  const llSwitch = llCard.getByRole("switch", { name: "LoveLive! 定时采集" });
  const bdSwitch = bdCard.getByRole("switch", { name: "BanG Dream! 定时采集" });
  await llSwitch.click();
  assert(await llSwitch.isDisabled());
  assert(!(await bdSwitch.isDisabled()));
  await bdSwitch.click();
  await bdCard.locator("button[role=switch][aria-checked=false]").waitFor();
  sourcePatchHold.resolve();
  await importPage.getByText("计划更新失败", { exact: true }).waitFor();
  assert.equal(await llSwitch.getAttribute("aria-checked"), "true");
  await llCard.locator("[data-discard=lovelive]").click();
  await llCard.getByText("已放弃", { exact: true }).waitFor();
  await llCard.getByText("待确认 1 首", { exact: true }).waitFor();
  assert.equal(importSourcesReads, sourcesBeforeActions);
  assert.equal(bandoriPreviewReads, previewBeforeActions);

  // 点「收录」打开预填新建歌曲弹窗：无模式切换栏，提交带上 externalRef 后该项移出
  await bdCard.locator('[data-collect-ref="bestdori:music:273"]').click();
  const createDialog = importPage.getByRole("dialog", { name: "新建歌曲" });
  await createDialog.waitFor();
  assert.equal(await createDialog.locator("[data-add-mode]").count(), 0);
  assert.equal(
    await createDialog.locator('input[name="songTitle"]').inputValue(),
    "[原曲] final phase",
  );
  assert.equal(
    await createDialog.locator('input[name="songAliases"]').inputValue(),
    "final phase",
  );
  await createDialog.locator('input[name="songArtists"]').fill("Morfonica");
  await createDialog
    .getByRole("button", { name: "新建歌曲", exact: true })
    .click();
  await createDialog.waitFor({ state: "hidden" });
  assert.equal(createdChanges.length, 1);
  assert.equal(
    createdChanges[0].changes[0].data.externalRef,
    "bestdori:music:273",
  );
  assert.deepEqual(createdChanges[0].changes[0].data.artists, ["Morfonica"]);
  assert.deepEqual(createdChanges[0].changes[0].data.categoryIds, [
    "cat_bd",
    "cat_ag",
  ]);
  await bdCard
    .locator('[data-review-ref="bestdori:music:273"]')
    .waitFor({ state: "hidden" });

  // 已自动处理栏只读
  await bdCard.locator("[data-preview-tab=automatic]").click();
  await bdCard.getByText("優勝 feat.Afterglow", { exact: true }).waitFor();

  // 390px 窄屏无横向溢出
  await importPage.setViewportSize({ width: 390, height: 844 });
  assert(
    await importPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await importPage.setViewportSize({ width: 1200, height: 844 });

  // 信息不全栏：已入库有「去曲库补全」且跳曲库后无资源歌曲可见，待入库无按钮
  await imasCard.locator("[data-preview=imas]").click();
  await imasCard
    .locator("[data-preview-tab=incomplete][aria-selected=true]")
    .waitFor();
  assert.equal(
    await imasCard
      .locator('[data-incomplete-ref="fujiwarahaji:song:9999"] button')
      .count(),
    0,
  );
  await imasCard.locator("[data-goto-song=s_viva_01]").click();
  await importPage.locator("article[data-track-id=s_viva_01]").waitFor();
  assert.equal(
    await importPage.evaluate(() =>
      localStorage.getItem("nicokara-show-empty"),
    ),
    null,
  );
  await importPage.close();

  // 导入页超长企划名、工作程序名、核对详情和失败链接不撑出卡片（1200px 与 390px）
  const longImpToken = "SuperLongImportTokenWithoutSpaces".repeat(4);
  const longImpUrl =
    "https://bestdori.com/info/songs/99999?detail=" + "z".repeat(120);
  const longImportPage = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  await longImportPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/workers")
      return route.fulfill({
        json: [
          {
            id: "w_long",
            name: longImpToken,
            capabilities: ["import"],
            lastSeenAt: stamp,
            online: true,
          },
        ],
      });
    if (url.pathname === "/api/workers/jobs")
      return route.fulfill({ json: [] });
    if (url.pathname === "/api/keys") return route.fulfill({ json: [] });
    if (url.pathname === "/api/import/sources")
      return route.fulfill({
        json: [
          {
            id: "lovelive",
            name: longImpToken,
            enabled: true,
            intervalHours: 168,
            autoImport: false,
            lastRequestedAt: stamp,
            latest: {
              id: "201",
              source: "lovelive",
              total: 10,
              newSongs: 0,
              reviews: 1,
              failures: 1,
              status: "completed",
              result: null,
              receivedAt: stamp,
              decidedAt: stamp,
            },
          },
        ],
      });
    if (url.pathname === "/api/import/catalogs/201")
      return route.fulfill({
        json: {
          id: "201",
          source: "lovelive",
          total: 10,
          newSongs: 0,
          status: "completed",
          result: null,
          receivedAt: stamp,
          decidedAt: stamp,
          songs: [],
          reviews: [
            {
              kind: "missing_artist",
              ref: "ll:long:1",
              title: longImpToken,
              note: longImpUrl,
              actionable: true,
              draft: {
                title: longImpToken,
                artists: [],
                aliases: [],
                categoryIds: [],
              },
            },
          ],
          incomplete: [],
          automatic: [],
          ignored: [],
          failures: [{ url: longImpUrl, reason: longImpUrl }],
        },
      });
    return route.continue();
  });
  await longImportPage.goto(origin + "/import");
  await longImportPage.locator("[data-source=lovelive]").waitFor();
  await longImportPage.locator("[data-preview=lovelive]").click();
  await longImportPage.locator('[data-review-ref="ll:long:1"]').waitFor();
  for (const width of [1200, 390]) {
    await longImportPage.setViewportSize({ width, height: 900 });
    for (const card of await longImportPage
      .locator("[data-import-page] .card")
      .all()) {
      const box = await card.evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
      assert(
        box.sw <= box.cw + 2,
        "import card overflowed at " + width + ": " + JSON.stringify(box),
      );
    }
    const projectCardRight = await longImportPage
      .locator("[data-source=lovelive]")
      .evaluate((el) => el.getBoundingClientRect().right);
    for (const sel of [
      "[data-source=lovelive] .proj-actions",
      "[data-source=lovelive] .proj-bar-right",
      '[data-review-ref="ll:long:1"] .row-actions',
    ]) {
      const right = await longImportPage
        .locator(sel)
        .evaluate((el) => el.getBoundingClientRect().right);
      assert(right <= projectCardRight + 1, sel + " escaped at " + width);
    }
  }
  await longImportPage.close();

  // 订阅名称行内编辑：Esc 取消、空名称禁保存、保存失败保留输入并报错、回车保存成功、390px 无溢出
  const subPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  let subItem = {
    id: "sub_1",
    kind: "uploader",
    target: "496052902",
    name: "UP 主 496052902",
    enabled: true,
    intervalHours: 24,
    running: false,
    queuePosition: null,
    lastStopped: false,
    lastRunAt: stamp,
    lastResult: { found: 10, created: 2, known: 8, failed: 0 },
    lastError: null,
  };
  let subPatchFail = true;
  const subPatches = [];
  await subPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/maintenance")
      return route.fulfill({
        json: {
          settings: {
            fullScanEvery: 5,
            recheckHours: 168,
            checkIntervalHours: 24,
          },
          status: {
            runningSince: null,
            lastFinishedAt: stamp,
            pausedUntil: null,
            checked: 1,
            changed: 0,
            unknown: 0,
          },
        },
      });
    if (
      url.pathname === "/api/subscriptions" &&
      route.request().method() === "GET"
    )
      return route.fulfill({ json: [subItem] });
    if (
      url.pathname === "/api/subscriptions/sub_1" &&
      route.request().method() === "PATCH"
    ) {
      const body = route.request().postDataJSON();
      subPatches.push(body);
      if (subPatchFail) {
        subPatchFail = false;
        return route.fulfill({
          status: 500,
          json: { message: "保存失败，请稍后重试" },
        });
      }
      subItem = { ...subItem, ...body };
      return route.fulfill({ json: subItem });
    }
    return route.continue();
  });

  await subPage.goto(origin + "/");
  await subPage.locator("[data-page=subscriptions]").click();
  const subRow = subPage.locator("[data-subscription=sub_1]");
  const nameBtn = subRow.locator("[data-edit-name=sub_1]");
  await nameBtn.getByText("UP 主 496052902", { exact: true }).waitFor();

  // Esc 取消不提交
  await nameBtn.click();
  const nameInput = subRow.locator("[data-edit-name-input=sub_1]");
  await nameInput.waitFor();
  await nameInput.fill("临时名字");
  await nameInput.press("Escape");
  await nameBtn.getByText("UP 主 496052902", { exact: true }).waitFor();
  assert.equal(subPatches.length, 0);

  // 空名称保存按钮禁用，回车不提交
  await nameBtn.click();
  await nameInput.fill("   ");
  assert(await subRow.locator("[data-edit-name-save=sub_1]").isDisabled());
  await nameInput.press("Enter");
  assert.equal(subPatches.length, 0);

  // 保存失败时保留输入内容并显示错误，随后回车重试成功
  await nameInput.fill("星野奏卡拉OK频道");
  await nameInput.press("Enter");
  await subRow
    .locator("[data-edit-name-error]")
    .getByText("保存失败，请稍后重试", { exact: true })
    .waitFor();
  assert.equal(await nameInput.inputValue(), "星野奏卡拉OK频道");

  // 390px 窄屏编辑态无横向溢出
  await subPage.setViewportSize({ width: 390, height: 844 });
  assert(
    await subPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await subPage.setViewportSize({ width: 1200, height: 844 });

  await nameInput.press("Enter");
  await nameBtn.getByText("星野奏卡拉OK频道", { exact: true }).waitFor();
  assert.deepEqual(subPatches, [
    { name: "星野奏卡拉OK频道" },
    { name: "星野奏卡拉OK频道" },
  ]);

  // 订阅名、来源和报错链接很长时，卡片不溢出且开关、扫描、删除和扫描间隔仍在卡片里
  subItem = {
    ...subItem,
    kind: "season",
    name: "SuperLongSubscriptionNameWithoutSpaces".repeat(4),
    target:
      "https://space.bilibili.com/4474587/lists/6710505?type=season&" +
      "x".repeat(120),
    lastError:
      "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?err=" +
      "e".repeat(120),
  };
  await subPage.reload();
  await subRow.locator(".sub-controls").waitFor();
  for (const width of [1200, 390]) {
    await subPage.setViewportSize({ width, height: 844 });
    const subCard = await subPage
      .locator("[data-subscriptions-page] .card")
      .first()
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      subCard.sw <= subCard.cw + 2,
      "subscription card overflowed at " +
        width +
        ": " +
        JSON.stringify(subCard),
    );
    for (const part of [".sub-controls", ".sub-foot-right"])
      assert(
        (await subRow
          .locator(part)
          .evaluate((el) => el.getBoundingClientRect().right)) <=
          subCard.right + 1,
        part + " escaped at " + width,
      );
  }
  await subPage.close();

  // 收藏与偏好资源：乐观更新、按项锁定可连点、失败回滚且不影响并发项、成功后不再重下收藏夹
  const favPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const favLibrary = {
    version: "5",
    categories: [],
    uploaders: [{ mid: 12345678, name: "星野奏" }],
    songs: [
      {
        id: "s_fav_1",
        title: "第一首歌",
        artists: ["星野奏"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
      {
        id: "s_fav_2",
        title: "第二首歌",
        artists: ["星野奏"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
    ],
    videos: [
      {
        id: "v_fav_1",
        songId: "s_fav_1",
        bvid: "BV1xx411c7m1",
        cid: 11,
        page: 1,
        title: "第一首歌 KTV",
        partTitle: "",
        uploaderMid: 12345678,
        duration: 210,
        vocal: "off",
        available: true,
        priority: 0,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_fav_2",
        songId: "s_fav_2",
        bvid: "BV1xx411c7m2",
        cid: 12,
        page: 1,
        title: "第二首歌 KTV",
        partTitle: "",
        uploaderMid: 12345678,
        duration: 210,
        vocal: "off",
        available: true,
        priority: 0,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
    ],
  };
  let favCollectionReads = 0;
  let favFirstHold = defer();
  let favFirstFailed = false;
  let prefFirstHold = defer();
  let prefFirstFailed = false;

  await favPage.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: favLibrary });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "haruka",
          role: "user",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/favorite-collections") {
      favCollectionReads++;
      return route.fulfill({
        json: {
          collections: [{ id: "default", name: "默认收藏夹", itemIds: [] }],
          favorites: [],
        },
      });
    }
    if (url.pathname === "/api/favorites") {
      const body = route.request().postDataJSON();
      if (body.itemId === "s_fav_1" && !favFirstFailed) {
        favFirstFailed = true;
        await favFirstHold.promise;
        return route.fulfill({
          status: 500,
          json: { message: "收藏写入失败" },
        });
      }
      return route.fulfill({ json: { success: true } });
    }
    if (url.pathname === "/api/favorites/batch") {
      const body = route.request().postDataJSON();
      return route.fulfill({
        json: { success: true, itemIds: body.itemIds, enabled: body.enabled },
      });
    }
    if (url.pathname === "/api/resource-preferences") {
      if (route.request().method() === "GET")
        return route.fulfill({ json: {} });
      const body = route.request().postDataJSON();
      if (body.songId === "s_fav_1" && !prefFirstFailed) {
        prefFirstFailed = true;
        await prefFirstHold.promise;
        return route.fulfill({
          status: 500,
          json: { message: "偏好写入失败" },
        });
      }
      return route.fulfill({ json: { success: true } });
    }
    return route.continue();
  });

  await favPage.goto(origin + "/");
  await favPage.locator("[data-account]").getByText("haruka").waitFor();
  const fav1 = favPage.locator("[data-fav=s_fav_1]");
  const fav2 = favPage.locator("[data-fav=s_fav_2]");
  await fav1.waitFor();
  const readsBeforeFav = favCollectionReads;

  // 点第一首立即生效且只锁第一首，不等返回即可点第二首；第一首失败回滚不影响第二首
  await fav1.click();
  assert.equal(await fav1.getAttribute("aria-pressed"), "true");
  assert(await fav1.isDisabled());
  assert(!(await fav2.isDisabled()));
  await fav2.click();
  assert.equal(await fav2.getAttribute("aria-pressed"), "true");
  favFirstHold.resolve();
  await favPage.getByText(/收藏写入失败/).waitFor();
  assert.equal(await fav1.getAttribute("aria-pressed"), "false");
  assert.equal(await fav2.getAttribute("aria-pressed"), "true");
  assert.equal(favCollectionReads, readsBeforeFav);

  // 再收藏第一首后切到收藏页：新收藏追加在默认收藏夹末尾（顺序为 第二首 → 第一首）
  await fav1.click();
  assert.equal(await fav1.getAttribute("aria-pressed"), "true");
  assert.equal(favCollectionReads, readsBeforeFav);
  await favPage.locator("[data-page=favorites]").click();
  await favPage.locator("article[data-track-id=s_fav_2]").waitFor();
  const orderedIds = await favPage
    .locator("article[data-track-id]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-track-id")));
  assert.deepEqual(orderedIds, ["s_fav_2", "s_fav_1"]);
  assert.equal(favCollectionReads, readsBeforeFav);

  // 偏好资源按曲目锁定：第一首请求未完时可直接点第二首；第一首失败回滚不影响第二首
  await favPage.locator("nav [data-page=library]").click();
  await favPage.locator("[data-toggle-resources=s_fav_1]").click();
  await favPage.locator("[data-toggle-resources=s_fav_2]").click();
  const pref1 = favPage.locator("[data-prefer-resource=v_fav_1]");
  const pref2 = favPage.locator("[data-prefer-resource=v_fav_2]");
  await pref1.click();
  assert.equal(await pref1.getAttribute("aria-pressed"), "true");
  assert(await pref1.isDisabled());
  assert(!(await pref2.isDisabled()));
  await pref2.click();
  assert.equal(await pref2.getAttribute("aria-pressed"), "true");
  prefFirstHold.resolve();
  await favPage.getByText("偏好写入失败", { exact: true }).waitFor();
  assert.equal(await pref1.getAttribute("aria-pressed"), "false");
  assert.equal(await pref2.getAttribute("aria-pressed"), "true");
  await favPage.close();

  // 审核页多 P 视频成组显示：默认收起、选部分呈半选态、整组选中后批量通过处理全部分 P
  const groupPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const groupVideos = [
    {
      id: "v_grp_p3",
      songId: null,
      bvid: "BV189wfzME8h",
      cid: 303,
      page: 3,
      title: "打轴人难得聚在一起的上海anisong纯k局day2",
      partTitle: "only my railgun",
      uploaderMid: 12345678,
      durationSec: 254,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_grp_p1",
      songId: null,
      bvid: "BV189wfzME8h",
      cid: 301,
      page: 1,
      title: "打轴人难得聚在一起的上海anisong纯k局day2",
      partTitle: "开场 & 残酷な天使のテーゼ",
      uploaderMid: 12345678,
      durationSec: 180,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_grp_p2",
      songId: null,
      bvid: "BV189wfzME8h",
      cid: 302,
      page: 2,
      title: "打轴人难得聚在一起的上海anisong纯k局day2",
      partTitle: "God knows...",
      uploaderMid: 12345678,
      durationSec: 257,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_single_keep",
      songId: "s_bind_01",
      bvid: "BV1kA411z7x2",
      cid: 304,
      page: 1,
      title: "普通单P卡拉OK",
      partTitle: "",
      uploaderMid: 12345678,
      durationSec: 210,
      vocal: "off",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
  ];
  const groupChangeBatches = [];
  await groupPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/review/queue")
      return route.fulfill({
        json: {
          version: "2",
          reports: [],
          excludedCounts: { songs: 0, videos: 0 },
          songs: sampleLibrary.songs,
          uploaders: sampleLibrary.uploaders,
          videos: groupVideos,
        },
      });
    if (url.pathname === "/api/changes") {
      const body = route.request().postDataJSON();
      groupChangeBatches.push(body.changes);
      const records = body.changes.map((change) => {
        const video = groupVideos.find((v) => v.id === change.id);
        return { ...video, ...change.data, updatedAt: stamp };
      });
      return route.fulfill({ json: { version: "3", records } });
    }
    return route.continue();
  });

  await groupPage.goto(origin + "/review");
  const groupItem = groupPage.locator('[data-review-group="BV189wfzME8h"]');
  const groupCheck = groupPage.locator('[data-check-group="BV189wfzME8h"]');
  await groupItem.waitFor();
  await groupPage.locator("[data-review-item=v_single_keep]").waitFor();
  // 默认收起，不渲染子分 P 行
  assert.equal(await groupItem.locator("[data-review-item]").count(), 0);
  await groupItem
    .locator('[data-group-badge="BV189wfzME8h"]')
    .getByText("3P", { exact: true })
    .waitFor();

  // 展开后按 P 号排，勾选其中一条时组头呈半选态
  await groupItem.locator('[data-toggle-group="BV189wfzME8h"]').click();
  const partIds = await groupItem
    .locator("[data-review-item]")
    .evaluateAll((els) => els.map((el) => el.dataset.reviewItem));
  assert.deepEqual(partIds, ["v_grp_p1", "v_grp_p2", "v_grp_p3"]);
  await groupItem
    .locator("[data-review-item=v_grp_p1] input[type=checkbox]")
    .check();
  assert.deepEqual(
    await groupCheck.evaluate((el) => ({
      checked: el.checked,
      indeterminate: el.indeterminate,
    })),
    { checked: false, indeterminate: true },
  );
  await groupItem
    .locator('[data-group-badge="BV189wfzME8h"]')
    .getByText("已选 1/3P", { exact: true })
    .waitFor();
  // 390px 窄屏无横向溢出
  await groupPage.setViewportSize({ width: 390, height: 844 });
  assert(
    await groupPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await groupPage.setViewportSize({ width: 1200, height: 844 });

  // 收起后再点组头复选框整组选中并批量通过：全部分 P 被处理，单 P 保留
  await groupItem.locator('[data-toggle-group="BV189wfzME8h"]').click();
  await groupCheck.check();
  await groupItem
    .locator('[data-group-badge="BV189wfzME8h"]')
    .getByText("已选 3/3P", { exact: true })
    .waitFor();
  await groupPage.locator("[data-batch-approve]").click();
  await groupItem.waitFor({ state: "detached" });
  await groupPage.locator("[data-review-item=v_single_keep]").waitFor();
  assert.equal(groupChangeBatches.length, 1);
  assert.deepEqual(
    groupChangeBatches[0].map((c) => [c.id, c.data.status]).sort(),
    [
      ["v_grp_p1", "reviewed"],
      ["v_grp_p2", "reviewed"],
      ["v_grp_p3", "reviewed"],
    ],
  );
  await groupPage.close();

  // 审核页「忽略」：单条忽略发 video.delete、整组批量忽略删除全部分 P、被报错与已排除不提供忽略
  const ignorePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const ignoreErrors = [];
  ignorePage.on("pageerror", (error) => ignoreErrors.push(error.message));
  const ignoreVideos = [
    {
      id: "v_ign_p1",
      songId: null,
      bvid: "BV1xH4y1m7K3",
      cid: 401,
      page: 1,
      title: "红莲wind 夜场唱K随录",
      partTitle: "红莲华",
      uploaderMid: 12345678,
      durationSec: 238,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_ign_p2",
      songId: null,
      bvid: "BV1xH4y1m7K3",
      cid: 402,
      page: 2,
      title: "红莲wind 夜场唱K随录",
      partTitle: "God knows...",
      uploaderMid: 12345678,
      durationSec: 279,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_ign_linked",
      songId: "s_bind_01",
      bvid: "BV1gL411p7R2",
      cid: 403,
      page: 1,
      title: "已关联待忽略资源",
      partTitle: "",
      uploaderMid: 12345678,
      durationSec: 237,
      vocal: "off",
      available: true,
      priority: 0,
      status: "unreviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_ign_pend",
      songId: null,
      bvid: "BV1pN411k7Q1",
      cid: 404,
      page: 1,
      title: "待入库忽略测试",
      partTitle: "",
      uploaderMid: 12345678,
      durationSec: 45,
      vocal: "unknown",
      available: true,
      priority: 0,
      status: "pending",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
    {
      id: "v_ign_rep",
      songId: "s_bind_01",
      bvid: "BV1rT411z7M5",
      cid: 405,
      page: 1,
      title: "被报错测试资源",
      partTitle: "",
      uploaderMid: 12345678,
      durationSec: 215,
      vocal: "off",
      available: true,
      priority: 0,
      status: "reviewed",
      keywords: [],
      sourceTags: [],
      updatedAt: stamp,
    },
  ];
  const ignoreExcludedVideo = {
    id: "v_ign_rej",
    songId: null,
    bvid: "BV1jK411a7B9",
    cid: 406,
    page: 1,
    title: "已排除测试资源",
    partTitle: "",
    uploaderMid: 12345678,
    durationSec: 198,
    vocal: "unknown",
    available: true,
    priority: 0,
    status: "rejected",
    keywords: [],
    sourceTags: [],
    updatedAt: stamp,
  };
  const ignoreBatches = [];
  let ignoreQueueReads = 0;
  let ignoreVersion = 2;
  await ignorePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/review/queue") {
      ignoreQueueReads++;
      return route.fulfill({
        json: {
          version: String(ignoreVersion),
          reports: [
            {
              id: 91,
              videoId: "v_ign_rep",
              kind: "wrong_song",
              note: "挂错歌",
              reporter: "user:tester",
              createdAt: stamp,
            },
          ],
          excludedCounts: { songs: 0, videos: 1 },
          songs: sampleLibrary.songs,
          uploaders: sampleLibrary.uploaders,
          videos: ignoreVideos,
        },
      });
    }
    if (url.pathname === "/api/review/excluded") {
      const kind = url.searchParams.get("kind");
      return route.fulfill({
        json: {
          songs: [],
          videos: kind === "video" ? [ignoreExcludedVideo] : [],
          uploaders: sampleLibrary.uploaders,
          nextCursor: null,
        },
      });
    }
    if (url.pathname === "/api/changes") {
      const body = route.request().postDataJSON();
      ignoreBatches.push(body.changes);
      ignoreVersion++;
      const records = body.changes.map((change) =>
        change.type === "video.delete"
          ? { id: change.id, updatedAt: null }
          : {
              ...ignoreVideos.find((v) => v.id === change.id),
              ...change.data,
              updatedAt: stamp,
            },
      );
      return route.fulfill({
        json: { version: String(ignoreVersion), records },
      });
    }
    return route.continue();
  });

  await ignorePage.goto(origin + "/review");
  const ignGroup = ignorePage.locator('[data-review-group="BV1xH4y1m7K3"]');
  await ignGroup.waitFor();
  await ignorePage.locator("[data-review-item=v_ign_linked]").waitFor();
  // 390px 窄屏下展开多 P 行含「忽略」按钮不溢出
  await ignGroup.locator('[data-toggle-group="BV1xH4y1m7K3"]').click();
  await ignorePage.setViewportSize({ width: 390, height: 844 });
  assert(
    await ignorePage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await ignorePage.setViewportSize({ width: 1200, height: 844 });
  await ignGroup.locator('[data-toggle-group="BV1xH4y1m7K3"]').click();

  // 桌面与 390px 窄屏下勾选「全选」前后，复选框位置不变，原位置不是任何批量按钮
  for (const [width, selector] of [
    [1200, ".check-all.wide-only input[type=checkbox]"],
    [390, ".check-all.narrow-only input[type=checkbox]"],
  ]) {
    await ignorePage.setViewportSize({ width, height: 844 });
    const box = ignorePage.locator(selector);
    const before = await box.boundingBox();
    assert(before, "select-all checkbox should be visible at " + width);
    await box.check();
    await ignorePage.locator("[data-batch-ignore]").waitFor();
    const after = await box.boundingBox();
    assert(
      Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1,
      `select-all moved at ${width}px: (${before.x},${before.y}) -> (${after.x},${after.y})`,
    );
    const hitAtBefore = await ignorePage.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return {
          isCheckAll: Boolean(el?.closest(".check-all")),
          isBatchButton: Boolean(
            el?.closest(
              "[data-batch-approve],[data-batch-reject],[data-batch-ignore],[data-batch-resolve],[data-batch-restore]",
            ),
          ),
        };
      },
      { x: before.x + before.width / 2, y: before.y + before.height / 2 },
    );
    assert.deepEqual(hitAtBefore, { isCheckAll: true, isBatchButton: false });
    if (width === 390) {
      assert(
        await ignorePage.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
    }
    await box.uncheck();
  }
  await ignorePage.setViewportSize({ width: 1200, height: 844 });

  // 单条忽略（已关联歌曲的资源）：行消失，发出 video.delete，不整页重载
  await ignorePage.locator("[data-ignore-video=v_ign_linked]").click();
  await ignorePage
    .locator("[data-review-item=v_ign_linked]")
    .waitFor({ state: "detached" });
  assert.deepEqual(ignoreBatches[0], [
    { type: "video.delete", id: "v_ign_linked", expected: stamp },
  ]);
  assert.equal(ignoreQueueReads, 1);

  // 整组勾选后批量忽略：全部分 P 被删除
  await ignorePage.locator('[data-check-group="BV1xH4y1m7K3"]').check();
  await ignorePage.locator("[data-batch-ignore]").click();
  await ignGroup.waitFor({ state: "detached" });
  assert.deepEqual(
    ignoreBatches[1].map((c) => [c.type, c.id, c.expected]).sort(),
    [
      ["video.delete", "v_ign_p1", stamp],
      ["video.delete", "v_ign_p2", stamp],
    ],
  );
  assert.equal(ignoreQueueReads, 1);

  // 待入库也有忽略按钮且可忽略
  await ignorePage.locator("[data-review-tab=pending]").click();
  await ignorePage.locator("[data-ignore-video=v_ign_pend]").click();
  await ignorePage
    .locator("[data-review-item=v_ign_pend]")
    .waitFor({ state: "detached" });
  assert.deepEqual(ignoreBatches[2], [
    { type: "video.delete", id: "v_ign_pend", expected: stamp },
  ]);

  // 被报错和已排除标签里没有单条忽略或批量忽略
  await ignorePage.locator("[data-review-tab=reported]").click();
  const ignRepRow = ignorePage.locator("[data-review-item=v_ign_rep]");
  await ignRepRow.waitFor();
  await ignRepRow.locator("input[type=checkbox]").check();
  assert.equal(await ignorePage.locator("[data-ignore-video]").count(), 0);
  assert.equal(await ignorePage.locator("[data-batch-ignore]").count(), 0);

  await ignorePage.locator("[data-review-tab=rejected]").click();
  const ignRejRow = ignorePage.locator("[data-review-item=v_ign_rej]");
  await ignRejRow.waitFor();
  await ignRejRow.locator("input[type=checkbox]").check();
  assert.equal(await ignorePage.locator("[data-ignore-video]").count(), 0);
  assert.equal(await ignorePage.locator("[data-batch-ignore]").count(), 0);
  assert.deepEqual(ignoreErrors, []);
  // 超长标题、分 P 标题、歌名、演唱者和报错链接不把按钮挤出审核卡片（桌面 1200px 与手机 390px）
  const longToken = "SuperLongUnbreakableTokenWithoutSpaces".repeat(4);
  const longUrl =
    "https://space.bilibili.com/4474587/lists/6710505?x=" + "a".repeat(120);
  const longSong = {
    ...sampleLibrary.songs[0],
    id: "s_long_rev",
    title: "超长曲名·ニコカラ·阿ni搜恩(洞哔曲)/卡拉OK字幕".repeat(3),
    artists: [longToken],
  };
  const longReviewPage = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  await longReviewPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({
        json: { ...sampleLibrary, songs: [longSong] },
      });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/review/queue")
      return route.fulfill({
        json: {
          version: "10",
          reports: [
            {
              id: 77,
              videoId: "v_long_r",
              kind: "wrong_song",
              note: longUrl,
              reporter: "user:tester",
              createdAt: stamp,
            },
          ],
          excludedCounts: { songs: 0, videos: 0 },
          songs: [longSong],
          uploaders: [{ mid: 12345678, name: longToken }],
          videos: [
            {
              id: "v_long_u",
              songId: "s_long_rev",
              bvid: "BV1Lt411x7aa",
              cid: 501,
              page: 1,
              title: longToken,
              partTitle: longUrl,
              uploaderMid: 12345678,
              durationSec: 256,
              vocal: "off",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
            {
              id: "v_long_r",
              songId: "s_long_rev",
              bvid: "BV1rT411z7M5",
              cid: 502,
              page: 1,
              title: longToken,
              partTitle: "",
              uploaderMid: 12345678,
              durationSec: 215,
              vocal: "off",
              available: true,
              priority: 0,
              status: "reviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
          ],
        },
      });
    return route.continue();
  });
  await longReviewPage.goto(origin + "/review");
  await longReviewPage.locator("[data-review-item=v_long_u]").waitFor();
  for (const width of [1200, 390]) {
    await longReviewPage.setViewportSize({ width, height: 900 });
    const panelRight = await longReviewPage
      .locator(".review-panel")
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      panelRight.sw <= panelRight.cw + 2,
      "review-panel overflowed at " + width + ": " + JSON.stringify(panelRight),
    );
    for (const sel of [
      "[data-review-item=v_long_u] .linked button",
      "[data-approve-video=v_long_u]",
      "[data-ignore-video=v_long_u]",
    ]) {
      const btnRight = await longReviewPage
        .locator(sel)
        .last()
        .evaluate((el) => el.getBoundingClientRect().right);
      assert(
        btnRight <= panelRight.right + 1,
        sel + " escaped review-panel at " + width,
      );
    }
  }
  await longReviewPage.locator("[data-review-tab=reported]").click();
  await longReviewPage.locator("[data-review-item=v_long_r]").waitFor();
  for (const width of [1200, 390]) {
    await longReviewPage.setViewportSize({ width, height: 900 });
    const panel = await longReviewPage
      .locator(".review-panel")
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      panel.sw <= panel.cw + 2,
      "reported review-panel overflowed at " + width,
    );
    const resolveRight = await longReviewPage
      .locator("[data-resolve-video=v_long_r]")
      .evaluate((el) => el.getBoundingClientRect().right);
    assert(
      resolveRight <= panel.right + 1,
      "resolve button escaped at " + width,
    );
  }
  await longReviewPage.close();

  await ignorePage.close();

  // 订阅扫描停止：点「停止扫描」发出 /stop 并回到普通状态；状态页 stopped 记录显示「已停止」而非「失败」
  const stopPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const stopErrors = [];
  stopPage.on("pageerror", (error) => stopErrors.push(error.message));
  let stopSub = {
    id: "sub_stop_1",
    kind: "uploader",
    target: "39140821",
    name: "穗村新手店员",
    enabled: true,
    intervalHours: 24,
    running: true,
    queuePosition: null,
    lastStopped: false,
    lastRunAt: stamp,
    lastResult: { found: 10, created: 2, known: 8, failed: 0 },
    lastError: null,
  };
  const stopCalls = [];
  const stopStatusPayload = {
    ...statusPayload,
    recent: [
      {
        id: "run_stopped_1",
        kind: "subscription",
        label: "穗村新手店员",
        status: "stopped",
        progress: { created: 3, known: 18, failed: 0 },
        videoCount: 3,
        error: null,
        startedAt: stamp,
        updatedAt: stamp,
        finishedAt: stamp,
      },
      {
        id: "run_failed_1",
        kind: "subscription",
        label: "失败来源",
        status: "failed",
        progress: { created: 0, known: 0, failed: 0 },
        videoCount: 0,
        error: "上游受限",
        startedAt: stamp,
        updatedAt: stamp,
        finishedAt: stamp,
      },
    ],
  };
  await stopPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: stopStatusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/maintenance")
      return route.fulfill({
        json: {
          settings: {
            fullScanEvery: 5,
            recheckHours: 168,
            checkIntervalHours: 24,
          },
          status: {
            runningSince: null,
            lastFinishedAt: stamp,
            pausedUntil: null,
            checked: 1,
            changed: 0,
            unknown: 0,
          },
        },
      });
    if (
      url.pathname === "/api/subscriptions" &&
      route.request().method() === "GET"
    )
      return route.fulfill({ json: [stopSub] });
    if (
      url.pathname === "/api/subscriptions/sub_stop_1/stop" &&
      route.request().method() === "POST"
    ) {
      stopCalls.push("sub_stop_1");
      stopSub = { ...stopSub, running: false, lastStopped: true };
      return route.fulfill({ json: stopSub });
    }
    return route.continue();
  });

  await stopPage.goto(origin + "/subscriptions");
  const stopRow = stopPage.locator("[data-subscription=sub_stop_1]");
  await stopRow.locator("[data-stop=sub_stop_1]").click();
  await stopRow.locator("[data-run=sub_stop_1]").waitFor();
  await stopRow.getByText("已停止", { exact: true }).waitFor();
  assert.deepEqual(stopCalls, ["sub_stop_1"]);

  await stopPage.locator("[data-page=status]").click();
  const stoppedRunRow = stopPage.locator("[data-recent-run=run_stopped_1]");
  await stoppedRunRow.getByText("已停止", { exact: true }).waitFor();
  assert.equal(await stoppedRunRow.locator(".fail-label").count(), 0);
  assert.equal(await stoppedRunRow.locator(".error-line").count(), 0);
  const failedRunRow = stopPage.locator("[data-recent-run=run_failed_1]");
  await failedRunRow.locator(".fail-label").getByText("失败").waitFor();
  assert.deepEqual(stopErrors, []);
  await stopPage.close();

  // 订阅扫描排队：排队中可取消排队、新建订阅不重复调 /run、状态页按顺序列出排队订阅名
  const queuePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const queueErrors = [];
  queuePage.on("pageerror", (error) => queueErrors.push(error.message));
  let queueSubs = [
    {
      id: "sub_q_1",
      kind: "uploader",
      target: "39140821",
      ownerMid: 39140821,
      ownerName: "穗村新手店员",
      name: "穗村新手店员",
      enabled: true,
      intervalHours: 24,
      running: true,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 10, created: 2, known: 8, failed: 0 },
      lastError: null,
    },
    {
      id: "sub_q_2",
      kind: "uploader",
      target: "28471902",
      ownerMid: 28471902,
      ownerName: "右代宫初音",
      name: "右代宫初音",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: 1,
      queuedFull: false,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 8, created: 1, known: 7, failed: 0 },
      lastError: null,
    },
    {
      id: "sub_q_3",
      kind: "season",
      target: "https://space.bilibili.com/4910283/lists/182736",
      ownerMid: 4910283,
      ownerName: "丸山彩也是加把劲骑士",
      name: "丸山彩也是加把劲骑士",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: 2,
      queuedFull: true,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 6, created: 0, known: 6, failed: 0 },
      lastError: null,
    },
  ];
  const cancelCalls = [];
  const runCalls = [];
  const queueStatusPayload = {
    ...statusPayload,
    running: [
      {
        id: "run_active_1",
        kind: "subscription",
        label: "穗村新手店员",
        status: "running",
        progress: { pages: 2, created: 4, known: 21, failed: 0 },
        videoCount: 4,
        error: null,
        startedAt: stamp,
        updatedAt: stamp,
        finishedAt: null,
      },
    ],
    queuedSubscriptions: [
      { name: "右代宫初音", full: false },
      { name: "丸山彩也是加把劲骑士", full: false },
      { name: "凛夜delin", full: false },
    ],
  };
  await queuePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: queueStatusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/maintenance")
      return route.fulfill({
        json: {
          settings: {
            fullScanEvery: 5,
            recheckHours: 168,
            checkIntervalHours: 24,
          },
          status: {
            runningSince: null,
            lastFinishedAt: stamp,
            pausedUntil: null,
            checked: 1,
            changed: 0,
            unknown: 0,
          },
        },
      });
    if (
      url.pathname === "/api/subscriptions" &&
      route.request().method() === "GET"
    )
      return route.fulfill({ json: queueSubs });
    if (
      url.pathname === "/api/subscriptions" &&
      route.request().method() === "POST"
    ) {
      const created = {
        id: "sub_q_4",
        kind: "uploader",
        target: "51829304",
        name: "凛夜delin",
        enabled: true,
        intervalHours: 24,
        running: false,
        queuePosition: 3,
        lastStopped: false,
        lastRunAt: null,
        lastResult: null,
        lastError: null,
      };
      queueSubs = [...queueSubs, created];
      return route.fulfill({ status: 201, json: created });
    }
    if (url.pathname.endsWith("/run") && route.request().method() === "POST") {
      runCalls.push(url.pathname);
      return route.fulfill({ json: queueSubs[0] });
    }
    if (
      url.pathname === "/api/subscriptions/sub_q_2/stop" &&
      route.request().method() === "POST"
    ) {
      cancelCalls.push("sub_q_2");
      queueSubs = queueSubs.map((s) =>
        s.id === "sub_q_2" ? { ...s, queuePosition: null } : s,
      );
      return route.fulfill({
        json: queueSubs.find((s) => s.id === "sub_q_2"),
      });
    }
    return route.continue();
  });

  await queuePage.goto(origin + "/subscriptions");
  const queuedRow = queuePage.locator("[data-subscription=sub_q_2]");
  await queuedRow.getByText("排队中", { exact: true }).waitFor();
  await queuePage
    .locator("[data-subscription=sub_q_3]")
    .getByText("排队中 · 完整扫描", { exact: true })
    .waitFor();
  await queuedRow.locator("[data-cancel-queue=sub_q_2]").click();
  await queuedRow.locator("[data-run=sub_q_2]").waitFor();
  assert.deepEqual(cancelCalls, ["sub_q_2"]);

  // 新建订阅后端自动入队，不再额外调用 /run
  await queuePage.getByLabel("订阅链接").fill("51829304");
  await queuePage
    .locator("[data-subscriptions-page]")
    .getByRole("button", { name: "订阅", exact: true })
    .click();
  await queuePage.getByText("已订阅「凛夜delin」，排队中").waitFor();
  assert.deepEqual(runCalls, []);

  // 状态页按顺序列出排队的订阅名，且 390px 窄屏无横向溢出
  await queuePage.locator("[data-page=status]").click();
  const runningCard = queuePage.locator("[data-running]");
  await runningCard.getByText("1 个进行中 · 3 个排队中").waitFor();
  const queuedNames = await runningCard
    .locator("[data-queued-subscriptions] li")
    .evaluateAll((items) =>
      items.map((el) => el.textContent.replace(/s+/g, " ").trim()),
    );
  assert.deepEqual(queuedNames, [
    "1右代宫初音",
    "2丸山彩也是加把劲骑士",
    "3凛夜delin",
  ]);
  await queuePage.setViewportSize({ width: 390, height: 844 });
  assert(
    await queuePage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  // 状态页进行中任务和展开资源列表含超长名称时，进度和时间不撑出卡片（1200px 与 390px）
  const longStatusName = "SuperLongStatusSubscriptionName".repeat(5);
  queueStatusPayload.running = [
    {
      id: "run_long_live",
      kind: "subscription",
      label: longStatusName,
      status: "running",
      progress: { pages: 3, created: 4, known: 21, failed: 0 },
      videoCount: 4,
      error: null,
      startedAt: stamp,
      updatedAt: stamp,
      finishedAt: null,
    },
  ];
  queueStatusPayload.queuedSubscriptions = [
    { name: longStatusName, full: false },
  ];
  queueStatusPayload.recent = [
    {
      id: "run_long_recent",
      kind: "subscription",
      label: longStatusName,
      status: "done",
      progress: { created: 1, known: 0, failed: 0 },
      videoCount: 1,
      error: null,
      startedAt: stamp,
      updatedAt: stamp,
      finishedAt: stamp,
    },
  ];
  await queuePage.route("**/api/status/runs/*", (route) =>
    route.fulfill({
      json: {
        run: queueStatusPayload.recent[0],
        videos: [
          {
            id: "v_status_long",
            bvid: "BV1Lt411x7aa",
            page: 1,
            title: longStatusName,
            partTitle: "",
            status: "unreviewed",
            available: true,
            songTitle: longStatusName,
            songArtists: [longStatusName],
          },
        ],
      },
    }),
  );
  await queuePage.setViewportSize({ width: 1200, height: 900 });
  await queuePage.locator("[data-status-page] .refresh-mini").click();
  await queuePage.locator("[data-run=run_long_live]").waitFor();
  await queuePage
    .locator("[data-recent-run=run_long_recent] .run-toggle")
    .click();
  await queuePage
    .locator("[data-recent-run=run_long_recent] .video-item")
    .waitFor();
  for (const width of [1200, 390]) {
    await queuePage.setViewportSize({ width, height: 900 });
    const runCard = await queuePage
      .locator("[data-running]")
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      runCard.sw <= runCard.cw + 2,
      "status running card overflowed at " +
        width +
        ": " +
        JSON.stringify(runCard),
    );
    const liveRight = await queuePage
      .locator("[data-run=run_long_live] .live-right")
      .evaluate((el) => el.getBoundingClientRect().right);
    assert(liveRight <= runCard.right + 1, "live-right escaped at " + width);
    const recentCard = await queuePage
      .locator("[data-recent]")
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      recentCard.sw <= recentCard.cw + 2,
      "status recent card overflowed at " +
        width +
        ": " +
        JSON.stringify(recentCard),
    );
  }
  assert.deepEqual(queueErrors, []);
  await queuePage.close();

  // 添加资源弹窗：超长分类名和超长失败链接不撑出分类选择框与结果列表（1200px 与 390px）
  const longAddToken = "SuperLongCategoryOrErrorWithoutSpaces".repeat(4);
  const longAddUrl =
    "https://www.bilibili.com/video/BV1Lt411x7aa?err=" + "y".repeat(120);
  const longAddPage = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  await longAddPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({
        json: {
          ...sampleLibrary,
          categories: [
            {
              id: "c_long_1",
              name: longAddToken,
              aliases: [],
              parentId: null,
              position: 0,
              updatedAt: stamp,
            },
          ],
        },
      });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/status")
      return route.fulfill({ json: statusPayload });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/submissions")
      return route.fulfill({
        json: {
          results: [
            { status: "failed", link: longAddUrl, message: longAddUrl },
          ],
        },
      });
    return route.continue();
  });
  await longAddPage.goto(origin + "/");
  await longAddPage.locator("[data-add-resources]").click();
  await longAddPage.locator("[data-add-mode=song]").click();
  await longAddPage.locator(".category-row input").first().check();
  for (const width of [1200, 390]) {
    await longAddPage.setViewportSize({ width, height: 900 });
    const picker = await longAddPage
      .locator(".category-picker")
      .evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      }));
    assert(
      picker.sw <= picker.cw + 2,
      "category-picker overflowed at " + width + ": " + JSON.stringify(picker),
    );
    const clearRight = await longAddPage
      .locator("[data-clear-categories]")
      .evaluate((el) => el.getBoundingClientRect().right);
    assert(
      clearRight <= picker.right + 1,
      "clear-categories escaped at " + width,
    );
  }
  await longAddPage.setViewportSize({ width: 1200, height: 900 });
  await longAddPage.locator("[data-add-mode=resources]").click();
  await longAddPage
    .locator("[data-add-resources-dialog] textarea")
    .fill("BV1Lt411x7aa");
  await longAddPage
    .locator("[data-add-resources-dialog] button[type=submit]")
    .click();
  await longAddPage.locator("[data-submission-summary]").waitFor();
  for (const width of [1200, 390]) {
    await longAddPage.setViewportSize({ width, height: 900 });
    const listBox = await longAddPage
      .locator(".association-list")
      .evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    assert(
      listBox.sw <= listBox.cw + 2,
      "association-list overflowed at " +
        width +
        ": " +
        JSON.stringify(listBox),
    );
  }
  await longAddPage.close();

  // 五处主次优先截断：空间只够放下主要信息时，先截次要信息，主要信息保持完整
  const priorityPage = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  const priorityErrors = [];
  priorityPage.on("pageerror", (error) => priorityErrors.push(error.message));
  const prioSubUrl =
    "https://space.bilibili.com/4474587/lists/6710505?type=season&sort=reverse&from=space_collection_long_query_01234567890123456789";
  const prioLongSubName =
    "合集·ACG日语卡拉OK字幕合集（持续更新・附带日文假名与罗马音双语滚动字幕完整典藏合集）";
  const prioStatusRecent = {
    id: "run_prio_recent",
    kind: "subscription",
    label: "穗村新手店员",
    status: "done",
    progress: { created: 1, known: 0, failed: 0 },
    videoCount: 1,
    error: null,
    startedAt: stamp,
    updatedAt: stamp,
    finishedAt: stamp,
  };
  await priorityPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/maintenance")
      return route.fulfill({
        json: {
          settings: {
            fullScanEvery: 5,
            recheckHours: 168,
            checkIntervalHours: 24,
          },
          status: {
            runningSince: null,
            lastFinishedAt: stamp,
            pausedUntil: null,
            checked: 1,
            changed: 0,
            unknown: 0,
          },
        },
      });
    if (url.pathname === "/api/subscriptions")
      return route.fulfill({
        json: [
          {
            id: "sub_prio_1",
            kind: "season",
            target: prioSubUrl,
            ownerMid: 4474587,
            ownerName: null,
            name: "合集·ACG日语卡拉OK字幕合集",
            enabled: true,
            intervalHours: 24,
            running: false,
            queuePosition: null,
            lastStopped: false,
            lastRunAt: stamp,
            lastResult: { found: 10, created: 1, known: 9, failed: 0 },
            lastError: null,
          },
          {
            id: "sub_prio_2",
            kind: "season",
            target: prioSubUrl,
            ownerMid: 4474588,
            ownerName: null,
            name: prioLongSubName,
            enabled: true,
            intervalHours: 24,
            running: false,
            queuePosition: null,
            lastStopped: false,
            lastRunAt: stamp,
            lastResult: { found: 10, created: 1, known: 9, failed: 0 },
            lastError: null,
          },
        ],
      });
    if (url.pathname === "/api/review/queue")
      return route.fulfill({
        json: {
          version: "11",
          reports: [],
          excludedCounts: { songs: 0, videos: 0 },
          songs: [
            {
              id: "s_prio_1",
              title: "一番の宝物（Yui final ver.）",
              artists: [
                "Girls Dead Monster starring LiSA / 麻枝准 / Angel Beats! 完整双语字幕收录版（Off Vocal）",
              ],
              aliases: [],
              keywords: [],
              note: "",
              categoryIds: [],
              groupId: null,
              status: "active",
              updatedAt: stamp,
            },
          ],
          uploaders: [
            {
              mid: 88001,
              name: "丸山彩也是加把劲骑士（ACG日语卡拉OK字幕搬运与自制频道・每周更新）",
            },
          ],
          videos: [
            {
              id: "v_prio_1",
              songId: "s_prio_1",
              bvid: "BV1Lt411x7aa",
              cid: 601,
              page: 12,
              title: "【ACG日语卡拉OK】一番の宝物 Original ver. Off Vocal",
              partTitle: "",
              uploaderMid: 88001,
              durationSec: 237,
              vocal: "off",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
          ],
        },
      });
    if (url.pathname === "/api/status")
      return route.fulfill({
        json: {
          ...statusPayload,
          running: [
            {
              id: "run_prio_live",
              kind: "subscription",
              label: prioLongSubName,
              status: "running",
              progress: { pages: 2, created: 4, known: 12, failed: 0 },
              videoCount: 4,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: null,
            },
          ],
          recent: [prioStatusRecent],
        },
      });
    if (url.pathname === "/api/status/runs/run_prio_recent")
      return route.fulfill({
        json: {
          run: prioStatusRecent,
          videos: [
            {
              id: "v_prio_status",
              bvid: "BV1Lt411x7aa",
              page: 1,
              title:
                "【ACG日语卡拉OK字幕】一番の宝物（Yui final ver.）Original ver. Off Vocal 高码率完整版",
              partTitle: "",
              status: "unreviewed",
              available: true,
              songTitle: "一番の宝物（Yui final ver.）",
              songArtists: [
                "Girls Dead Monster starring LiSA / 麻枝准 / Angel Beats! 完整双语字幕收录版",
              ],
            },
          ],
        },
      });
    if (url.pathname === "/api/workers") return route.fulfill({ json: [] });
    if (url.pathname === "/api/workers/jobs")
      return route.fulfill({ json: [] });
    if (url.pathname === "/api/keys") return route.fulfill({ json: [] });
    if (url.pathname === "/api/import/sources")
      return route.fulfill({
        json: [
          {
            id: "bandori",
            name: "BanG Dream!",
            enabled: true,
            intervalHours: 168,
            autoImport: false,
            lastRequestedAt: stamp,
            latest: {
              id: "301",
              source: "bandori",
              total: 10,
              newSongs: 1,
              reviews: 0,
              failures: 1,
              status: "pending",
              result: null,
              receivedAt: stamp,
              decidedAt: null,
            },
          },
        ],
      });
    if (url.pathname === "/api/import/catalogs/301")
      return route.fulfill({
        json: {
          id: "301",
          source: "bandori",
          total: 10,
          newSongs: 1,
          status: "pending",
          result: null,
          receivedAt: stamp,
          decidedAt: null,
          songs: [
            {
              ref: "bd:prio:1",
              title: "碧天伴走（TVアニメ『BanG Dream! It's MyGO!!!!!』挿入歌）",
              artists: [
                "MyGO!!!!!（高松燈・千早愛音・要楽奈・長崎そよ・椎名立希 / BanG Dream! Project Official Full Cast）",
              ],
              aliases: [],
              categories: [["BanG Dream!"]],
            },
          ],
          reviews: [],
          incomplete: [],
          automatic: [],
          ignored: [],
          failures: [
            {
              url: "https://bestdori.com/info/songs/460/detail?lang=jp&source=moenotes_merge_check_2026&retry=3&catalog=bangdream_full_export",
              reason: "上游返回 503 服务暂不可用，已跳过本条待下次重试",
            },
          ],
        },
      });
    if (url.pathname === "/api/bilibili-search")
      return route.fulfill({
        json: {
          success: true,
          items: [
            {
              bvid: "BV1gL411p7R2",
              title: "【ACG日语卡拉OK字幕】紅蓮華 / LiSA Off Vocal",
              author:
                "丸山彩也是加把劲骑士（ACG日语卡拉OK字幕搬运与自制频道・每周持续更新汇总合集）",
              duration: 237,
              pic: "",
            },
          ],
        },
      });
    return route.continue();
  });

  const measure = (locator) =>
    locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        w: Math.round(r.width),
        h: Math.round(r.height),
        top: Math.round(r.top),
        sw: el.scrollWidth,
        cw: el.clientWidth,
      };
    });
  const prioFailures = [];
  const expectOk = (cond, msg) => {
    if (!cond) prioFailures.push(msg);
  };

  // 1. 订阅页：订阅名完整显示，来源链接先截断；订阅名也超长时来源链接仍保留外链图标
  await priorityPage.goto(origin + "/subscriptions");
  await priorityPage.locator("[data-subscription=sub_prio_1]").waitFor();
  const sub1Name = await measure(
    priorityPage.locator("[data-subscription=sub_prio_1] .sub-name-text"),
  );
  const sub1Link = await measure(
    priorityPage.locator("[data-subscription=sub_prio_1] .sub-link > span"),
  );
  expectOk(
    sub1Name.sw <= sub1Name.cw + 1 && sub1Link.sw > sub1Link.cw + 1,
    "subscriptions(1200): primary intact while secondary truncates: " +
      JSON.stringify({ sub1Name, sub1Link }),
  );
  expectOk(
    Math.abs(sub1Link.top - sub1Name.top) < 12,
    "subscriptions(1200): same line: " + JSON.stringify({ sub1Name, sub1Link }),
  );
  const sub2LinkBox = await measure(
    priorityPage.locator("[data-subscription=sub_prio_2] .sub-link"),
  );
  expectOk(
    sub2LinkBox.w >= 12,
    "subscriptions(1200): sub2 external icon remains visible: " +
      JSON.stringify(sub2LinkBox),
  );
  await priorityPage.setViewportSize({ width: 390, height: 900 });
  const sub1NameM = await measure(
    priorityPage.locator("[data-subscription=sub_prio_1] .sub-name-text"),
  );
  const sub1LinkM = await measure(
    priorityPage.locator("[data-subscription=sub_prio_1] .sub-link > span"),
  );
  expectOk(
    sub1NameM.sw <= sub1NameM.cw + 1 &&
      sub1LinkM.sw > sub1LinkM.cw + 1 &&
      Math.abs(sub1LinkM.top - sub1NameM.top) < 12,
    "subscriptions(390): primary intact while secondary truncates on same line: " +
      JSON.stringify({ sub1NameM, sub1LinkM }),
  );
  await priorityPage.setViewportSize({ width: 1200, height: 900 });

  // 2. 审核页：关联歌名完整显示时演唱者先截断；元信息行 UP 主完整显示时 BV 号在同行先截断
  await priorityPage.goto(origin + "/review");
  await priorityPage.locator("[data-review-item=v_prio_1]").waitFor();
  const revSong = await measure(
    priorityPage.locator(
      "[data-review-item=v_prio_1] .slot.linked .song-name b",
    ),
  );
  const revArtist = await measure(
    priorityPage.locator(
      "[data-review-item=v_prio_1] .slot.linked .song-name small",
    ),
  );
  expectOk(
    revSong.sw <= revSong.cw + 1 && revArtist.sw > revArtist.cw + 1,
    "review(song): primary intact while secondary truncates: " +
      JSON.stringify({ revSong, revArtist }),
  );
  const revUp = await measure(
    priorityPage
      .locator("[data-review-item=v_prio_1] .item-meta span")
      .filter({ hasText: "丸山彩也是加把劲骑士" })
      .first(),
  );
  const revBvid = await measure(
    priorityPage.locator("[data-review-item=v_prio_1] .item-meta .bvid"),
  );
  expectOk(
    revUp.sw <= revUp.cw + 1 &&
      revUp.h < 28 &&
      revBvid.sw > revBvid.cw + 1 &&
      Math.abs(revBvid.top - revUp.top) < 12,
    "review(meta): UP intact while bvid truncates on same line: " +
      JSON.stringify({ revUp, revBvid }),
  );

  // 3. 状态页：进行中任务开始时间与进度固定不缩；展开资源列表视频标题完整显示时关联歌曲先截断
  await priorityPage.goto(origin + "/status");
  await priorityPage.locator("[data-run=run_prio_live]").waitFor();
  const liveAnchor = await measure(
    priorityPage.locator("[data-run=run_prio_live] .live-anchor"),
  );
  const liveTime = await measure(
    priorityPage.locator("[data-run=run_prio_live] .live-time"),
  );
  expectOk(
    liveAnchor.sw <= liveAnchor.cw + 1 &&
      liveAnchor.h < 28 &&
      liveTime.sw <= liveTime.cw + 1 &&
      liveTime.h < 28,
    "status(live): progress and start time stay fixed: " +
      JSON.stringify({ liveAnchor, liveTime }),
  );
  await priorityPage
    .locator("[data-recent-run=run_prio_recent] .run-toggle")
    .click();
  await priorityPage
    .locator("[data-recent-run=run_prio_recent] .video-item")
    .waitFor();
  const stVideo = await measure(
    priorityPage.locator("[data-recent-run=run_prio_recent] .video-link span"),
  );
  const stSong = await measure(
    priorityPage.locator("[data-recent-run=run_prio_recent] .video-song"),
  );
  expectOk(
    stVideo.sw <= stVideo.cw + 1 && stSong.sw > stSong.cw + 1,
    "status(video): title intact while linked song truncates: " +
      JSON.stringify({ stVideo, stSong }),
  );

  // 4. 导入页：新歌曲名完整显示时演唱者先截断；失败原因完整显示时来源链接先截断
  await priorityPage.goto(origin + "/import");
  await priorityPage.locator("[data-source=bandori]").waitFor();
  await priorityPage.locator("[data-preview=bandori]").click();
  await priorityPage.locator(".song-list .song-row").first().waitFor();
  const impSong = await measure(
    priorityPage
      .locator(".song-list .song-row .song-left > *")
      .filter({ hasText: "碧天伴走" })
      .first(),
  );
  const impArtist = await measure(
    priorityPage
      .locator(".song-list .song-row .song-left > *")
      .filter({ hasText: "高松燈" })
      .first(),
  );
  expectOk(
    impSong.sw <= impSong.cw + 1 &&
      impSong.h < 28 &&
      impArtist.sw > impArtist.cw + 1,
    "import(songs): title intact while artist truncates: " +
      JSON.stringify({ impSong, impArtist }),
  );
  await priorityPage
    .locator("[data-source=bandori]")
    .getByRole("tab", { name: /失败/ })
    .click();
  await priorityPage.locator(".song-list .song-row").first().waitFor();
  const impReason = await measure(
    priorityPage
      .locator(".song-list .song-row .song-left > *")
      .filter({ hasText: "上游返回 503" })
      .first(),
  );
  const impFailUrl = await measure(
    priorityPage
      .locator(".song-list .song-row .song-left > *")
      .filter({ hasText: "bestdori.com" })
      .first(),
  );
  expectOk(
    impReason.sw <= impReason.cw + 1 &&
      impReason.h < 28 &&
      impFailUrl.sw > impFailUrl.cw + 1,
    "import(failures): reason intact while url truncates: " +
      JSON.stringify({ impReason, impFailUrl }),
  );

  // 5. 添加资源弹窗：搜索结果行 UP 主放得下时保持完整，BV 号先截断
  await priorityPage.goto(origin + "/");
  await priorityPage.locator("[data-find-resources=s_bind_01]").click();
  await priorityPage
    .locator("[data-add-resources-dialog]")
    .getByRole("button", { name: "在 B 站搜索", exact: true })
    .click();
  await priorityPage.locator("[data-search-hits] .row").first().waitFor();
  const addMetaCheck = await priorityPage
    .locator("[data-search-hits] .row .row-meta")
    .first()
    .evaluate((meta) => {
      const children = [...meta.children];
      const authorEl =
        children.find((el) =>
          el.textContent?.includes("丸山彩也是加把劲骑士"),
        ) ?? meta;
      const bvidEl =
        children.find((el) => el.textContent?.includes("BV1gL411p7R2")) ?? meta;
      return {
        authorSw: authorEl.scrollWidth,
        authorCw: authorEl.clientWidth,
        bvidSw: bvidEl.scrollWidth,
        bvidCw: bvidEl.clientWidth,
      };
    });
  expectOk(
    addMetaCheck.authorSw <= addMetaCheck.authorCw + 1 &&
      addMetaCheck.bvidSw > addMetaCheck.bvidCw + 1,
    "addDialog(hits): author intact while bvid truncates: " +
      JSON.stringify(addMetaCheck),
  );

  assert.deepEqual(priorityErrors, []);
  assert.deepEqual(
    prioFailures,
    [],
    "Priority truncation failures:\n" + prioFailures.join("\n"),
  );
  await priorityPage.close();

  // 订阅页按 UP 主自动归组：同 UP 主 >= 2 收成一组默认收起、1 条照常单行、未知 UP 主放末尾（1 条单行 / >= 2 收成「其他」），收起态可见扫描/排队/出错状态
  const subGroupPage = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  const subGroupErrors = [];
  subGroupPage.on("pageerror", (error) => subGroupErrors.push(error.message));
  let groupedSubs = [
    {
      id: "sg_u1_1",
      kind: "season",
      target: "https://space.bilibili.com/33091201/lists/1827361?type=season",
      ownerMid: 33091201,
      ownerName: "右代宫初音",
      name: "合集·游戏/同人/其他投屏合集",
      enabled: true,
      intervalHours: 24,
      running: true,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: null,
      lastError: null,
    },
    {
      id: "sg_single_1",
      kind: "uploader",
      target: "39140821",
      ownerMid: 39140821,
      ownerName: "穗村新手店员",
      name: "穗村新手店员",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 10, created: 2, known: 8, failed: 0 },
      lastError: null,
    },
    {
      id: "sg_other_1",
      kind: "video",
      target: "BV1gL411p7R2",
      ownerMid: null,
      ownerName: null,
      name: "未知 UP 主视频 A",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: null,
      lastResult: null,
      lastError: null,
    },
    {
      id: "sg_u2_1",
      kind: "season",
      target: prioSubUrl,
      ownerMid: 4474587,
      ownerName: null,
      name: "合集·ACG日语卡拉OK字幕合集",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: null,
      lastError: "上游拦截（412）",
    },
    {
      id: "sg_u1_2",
      kind: "season",
      target: "https://space.bilibili.com/33091201/lists/1827362?type=season",
      ownerMid: 33091201,
      ownerName: "右代宫初音",
      name: "合集·anisong投屏合集",
      enabled: true,
      intervalHours: 24,
      running: false,
      queuePosition: 1,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: null,
      lastError: null,
    },
    {
      id: "sg_u2_2",
      kind: "favorite",
      target: "https://space.bilibili.com/4474587/favlist?fid=291847102",
      ownerMid: 4474587,
      ownerName: null,
      name: "收藏夹·纯K投屏备用整理",
      enabled: true,
      intervalHours: 168,
      running: false,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 24, created: 0, known: 24, failed: 0 },
      lastError: null,
    },
    {
      id: "sg_other_2",
      kind: "favorite",
      target: "8810293",
      ownerMid: null,
      ownerName: null,
      name: "早期收藏夹 8810293",
      enabled: false,
      intervalHours: 168,
      running: false,
      queuePosition: null,
      lastStopped: false,
      lastRunAt: stamp,
      lastResult: { found: 12, created: 0, known: 12, failed: 0 },
      lastError: null,
    },
  ];
  await subGroupPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/maintenance")
      return route.fulfill({
        json: {
          settings: {
            fullScanEvery: 5,
            recheckHours: 168,
            checkIntervalHours: 24,
          },
          status: {
            runningSince: null,
            lastFinishedAt: stamp,
            pausedUntil: null,
            checked: 1,
            changed: 0,
            unknown: 0,
          },
        },
      });
    if (url.pathname === "/api/subscriptions")
      return route.fulfill({ json: groupedSubs });
    return route.continue();
  });

  await subGroupPage.goto(origin + "/subscriptions");
  await subGroupPage
    .locator("[data-subscription-group='uploader:33091201']")
    .waitFor();

  // 顺序：右代宫初音组(最早) → 穗村新手店员(单行) → UP 主 4474587 组 → 其他组(末尾)
  const entryOrder = await subGroupPage
    .locator(".sub-list > .sub-entry")
    .evaluateAll((els) =>
      els.map((el) => {
        const g = el.getAttribute("data-subscription-group");
        if (g) return "group:" + g;
        return (
          "single:" +
          el
            .querySelector("[data-subscription]")
            ?.getAttribute("data-subscription")
        );
      }),
    );
  assert.deepEqual(entryOrder, [
    "group:uploader:33091201",
    "single:sg_single_1",
    "group:uploader:4474587",
    "group:other",
  ]);

  // 默认全部收起：组内子项不可见，单行直接可见；组头展示名称/回退名、订阅数和扫描/排队/出错状态
  assert.equal(
    await subGroupPage.locator("[data-subscription=sg_u1_1]").count(),
    0,
  );
  assert.equal(
    await subGroupPage.locator("[data-subscription=sg_single_1]").count(),
    1,
  );
  const g1 = subGroupPage.locator(
    "[data-subscription-group='uploader:33091201']",
  );
  await g1.getByText("右代宫初音", { exact: true }).waitFor();
  await g1.getByText("已启用 2/2", { exact: true }).waitFor();
  await g1
    .locator(".sub-group-foot")
    .getByText("正在扫描", { exact: true })
    .waitFor();
  await g1
    .locator(".sub-group-foot")
    .getByText("排队中 1", { exact: true })
    .waitFor();
  await g1
    .locator(".sub-group-foot")
    .getByText("2 个合集", { exact: true })
    .waitFor();
  const g2 = subGroupPage.locator(
    "[data-subscription-group='uploader:4474587']",
  );
  await g2.getByText("UP 主 4474587", { exact: true }).waitFor();
  await g2.getByText("已启用 2/2", { exact: true }).waitFor();
  await g2
    .locator(".sub-group-foot")
    .getByText("1 个出错", { exact: true })
    .waitFor();
  await g2
    .locator(".sub-group-foot")
    .getByText("合集 1、收藏夹 1", { exact: true })
    .waitFor();
  // 其他组含 1 条启用（视频分 P）+ 1 条停用（收藏夹）：组头显示 1/2，副行只列已启用的类型
  const gOther = subGroupPage.locator("[data-subscription-group='other']");
  await gOther.getByText("其他", { exact: true }).waitFor();
  await gOther.getByText("已启用 1/2", { exact: true }).waitFor();
  await gOther
    .locator(".sub-group-foot")
    .getByText("1 个视频分 P", { exact: true })
    .waitFor();
  assert.equal(
    await gOther
      .locator(".sub-group-foot")
      .getByText(/收藏夹/)
      .count(),
    0,
  );

  // 收起态分组与单条订阅均为统一轻双行，高度节奏一致
  const g1Height = await g1.evaluate((el) => el.getBoundingClientRect().height);
  const singleHeight = await subGroupPage
    .locator("[data-subscription=sg_single_1]")
    .evaluate((el) => el.getBoundingClientRect().height);
  assert(
    Math.abs(g1Height - singleHeight) <= 12,
    "collapsed group and single row height diverged: " +
      JSON.stringify({ g1Height, singleHeight }),
  );

  // 点展开：组头不再重复显示汇总状态文字，状态只在具体子项上显示；桌面和 390px 手机均无横向溢出
  await g1.locator("[data-toggle-sub-group='uploader:33091201']").click();
  assert.equal(await g1.locator(".sub-group-foot").count(), 0);
  assert.equal(
    await g1
      .locator(".sub-group-head")
      .getByText(/正在扫描|排队中/)
      .count(),
    0,
  );
  await subGroupPage.locator("[data-subscription=sg_u1_1]").waitFor();
  await subGroupPage.locator("[data-subscription=sg_u1_2]").waitFor();
  await g2.locator("[data-toggle-sub-group='uploader:4474587']").click();
  assert.equal(
    await g2.locator(".sub-group-head").getByText(/出错/).count(),
    0,
  );
  await subGroupPage.locator("[data-subscription=sg_u2_1]").waitFor();
  for (const width of [1200, 390]) {
    await subGroupPage.setViewportSize({ width, height: 900 });
    const cardBox = await subGroupPage
      .locator("[data-subscriptions-page] .card")
      .first()
      .evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    assert(
      cardBox.sw <= cardBox.cw + 2,
      "grouped subscriptions card overflowed at " +
        width +
        ": " +
        JSON.stringify(cardBox),
    );
  }
  await subGroupPage.setViewportSize({ width: 1200, height: 900 });

  // 再次点收起：组内子项隐藏，组头汇总状态重新出现
  await g1.locator("[data-toggle-sub-group='uploader:33091201']").click();
  assert.equal(
    await subGroupPage.locator("[data-subscription=sg_u1_1]").count(),
    0,
  );
  await g1
    .locator(".sub-group-head")
    .getByText("正在扫描", { exact: true })
    .waitFor();
  await g1
    .locator(".sub-group-head")
    .getByText("排队中 1", { exact: true })
    .waitFor();

  // 整组全部停用时：组头显示 0/2，副行只显示「已全部停用」而不列已停用类型
  groupedSubs = groupedSubs.map((item) =>
    item.id === "sg_other_1" ? { ...item, enabled: false } : item,
  );
  await subGroupPage.reload();
  await gOther.getByText("已启用 0/2", { exact: true }).waitFor();
  await gOther
    .locator(".sub-group-foot")
    .getByText("已全部停用", { exact: true })
    .waitFor();
  assert.equal(
    await gOther
      .locator(".sub-group-foot")
      .getByText(/视频分 P|收藏夹/)
      .count(),
    0,
  );

  // 认不出 UP 主的订阅只有 1 条时：不建「其他」组，照常单行放在末尾
  groupedSubs = groupedSubs.filter((item) => item.id !== "sg_other_2");
  await subGroupPage.reload();
  await subGroupPage.locator("[data-subscription=sg_other_1]").waitFor();
  assert.equal(
    await subGroupPage.locator("[data-subscription-group='other']").count(),
    0,
  );
  const lastEntryId = await subGroupPage
    .locator(".sub-list > .sub-entry")
    .last()
    .locator("[data-subscription]")
    .getAttribute("data-subscription");
  assert.equal(lastEntryId, "sg_other_1");

  assert.deepEqual(subGroupErrors, []);
  await subGroupPage.close();

  // 状态页人声检测进度与全站人声分布：运行中/受限暂停显示进度卡，空闲与未配置时不显示在线状态但保留全站分布
  const vocalStatusPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const vocalStatusErrors = [];
  vocalStatusPage.on("pageerror", (error) =>
    vocalStatusErrors.push(error.message),
  );
  let vocalWorkersMock = [
    {
      state: "running",
      startedAt: new Date(Date.now() - 14 * 60_000).toISOString(),
      total: 994,
      done: 635,
      on: 321,
      off: 242,
      undecided: 68,
      failed: 4,
      lastSeenAt: stamp,
    },
  ];
  await vocalStatusPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({ status: 401, json: { error: "未登录" } });
    if (url.pathname === "/api/status")
      return route.fulfill({
        json: {
          ...statusPayload,
          catalog: {
            ...statusPayload.catalog,
            vocalOn: 6706,
            vocalOff: 3989,
            vocalUnknown: 2854,
          },
          running: [],
          queuedSubscriptions: [],
          vocalWorkers: vocalWorkersMock,
        },
      });
    return route.continue();
  });

  await vocalStatusPage.goto(origin + "/status");
  const runningSection = vocalStatusPage.locator("[data-running]");
  const vocalCard = runningSection.locator("[data-vocal-run=running]");
  await vocalCard.waitFor();
  await runningSection
    .locator(".card-meta")
    .getByText("1 个进行中", { exact: true })
    .waitFor();
  await vocalCard.getByText("人声检测", { exact: true }).waitFor();
  await vocalCard.getByText("63%", { exact: true }).waitFor();
  const runningSummary = await vocalCard.locator(".live-summary").textContent();
  assert(runningSummary?.includes("已检测 635 / 994 个分 P"), runningSummary);
  assert(runningSummary?.includes("有人声 321"), runningSummary);
  assert(runningSummary?.includes("无人声 242"), runningSummary);
  assert(runningSummary?.includes("拿不准 68"), runningSummary);
  assert(runningSummary?.includes("失败 4"), runningSummary);
  const vocalFoot = runningSection.locator("[data-vocal-summary]");
  await vocalFoot.getByText("全站人声", { exact: true }).waitFor();
  const footText = await vocalFoot.textContent();
  assert(footText?.includes("有人声 6,706"), footText);
  assert(footText?.includes("无人声 3,989"), footText);
  assert(footText?.includes("未标注 2,854"), footText);
  for (const width of [1200, 390]) {
    await vocalStatusPage.setViewportSize({ width, height: 844 });
    const box = await runningSection.evaluate((el) => ({
      sw: el.scrollWidth,
      cw: el.clientWidth,
    }));
    assert(
      box.sw <= box.cw + 2,
      "status vocal card overflowed at " + width + ": " + JSON.stringify(box),
    );
  }
  assert.equal(await vocalCard.locator(".vocal-model-label").count(), 0);
  await vocalStatusPage.setViewportSize({ width: 1200, height: 844 });

  // PANNs 与 Kim 同时运行时分别标出模型名，1200px 与 390px 均无横向溢出
  vocalWorkersMock = [
    {
      state: "running",
      model: "panns-mobilenetv2",
      startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
      total: 204,
      done: 138,
      on: 92,
      off: 31,
      undecided: 15,
      failed: 0,
      lastSeenAt: stamp,
    },
    {
      state: "running",
      model: "kim-vocal-2",
      startedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
      total: 41,
      done: 19,
      on: 16,
      off: 2,
      undecided: 1,
      failed: 0,
      lastSeenAt: stamp,
    },
  ];
  await vocalStatusPage.reload();
  await runningSection
    .locator(".card-meta")
    .getByText("2 个进行中", { exact: true })
    .waitFor();
  await runningSection
    .locator('[data-vocal-model="panns-mobilenetv2"] .vocal-model-label')
    .getByText("PANNs", { exact: true })
    .waitFor();
  await runningSection
    .locator('[data-vocal-model="kim-vocal-2"] .vocal-model-label')
    .getByText("Kim", { exact: true })
    .waitFor();
  for (const width of [1200, 390]) {
    await vocalStatusPage.setViewportSize({ width, height: 844 });
    const box = await runningSection.evaluate((el) => ({
      sw: el.scrollWidth,
      cw: el.clientWidth,
    }));
    assert(
      box.sw <= box.cw + 2,
      "dual vocal worker cards overflowed at " +
        width +
        ": " +
        JSON.stringify(box),
    );
  }
  await vocalStatusPage.setViewportSize({ width: 1200, height: 844 });

  // 受限暂停：显示暂停提示，为 0 的拿不准/失败不显示
  vocalWorkersMock = [
    {
      state: "paused",
      startedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
      total: 500,
      done: 200,
      on: 120,
      off: 80,
      undecided: 0,
      failed: 0,
      lastSeenAt: stamp,
    },
  ];
  await vocalStatusPage.reload();
  const pausedCard = runningSection.locator("[data-vocal-run=paused]");
  await pausedCard.waitFor();
  await pausedCard.getByText("40%", { exact: true }).waitFor();
  const pausedSummary = await pausedCard.locator(".live-summary").textContent();
  assert(pausedSummary?.includes("受限暂停，等待下一轮重试"), pausedSummary);
  assert(!pausedSummary?.includes("拿不准"), pausedSummary);
  assert(!pausedSummary?.includes("失败"), pausedSummary);

  // 空闲与未配置：不显示进度卡、不显示在线/未在线，但全站人声分布始终显示
  for (const nextWorkers of [
    [
      {
        state: "idle",
        startedAt: null,
        total: 0,
        done: 0,
        on: 0,
        off: 0,
        undecided: 0,
        failed: 0,
        lastSeenAt: stamp,
      },
    ],
    [],
  ]) {
    vocalWorkersMock = nextWorkers;
    await vocalStatusPage.reload();
    await runningSection
      .getByText("当前没有任务在运行", { exact: true })
      .waitFor();
    assert.equal(await runningSection.locator("[data-vocal-run]").count(), 0);
    assert.equal(await runningSection.getByText(/在线空闲|未在线/).count(), 0);
    await vocalFoot.getByText("全站人声", { exact: true }).waitFor();
  }

  assert.deepEqual(vocalStatusErrors, []);
  await vocalStatusPage.close();

  // 曲库分 P 标题：资源行总标题在前且分 P 同名不重复、复制分享为「总标题 · 分 P」、未关联卡片用总标题且副行带分 P 搜分 P 能找到、手机宽度不溢出
  const partTitlePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const partTitleErrors = [];
  partTitlePage.on("pageerror", (error) => partTitleErrors.push(error.message));
  await partTitlePage.addInitScript(() => {
    window.__copiedTexts = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedTexts.push(text);
        },
      },
    });
  });
  const partTitleLibrary = {
    version: "1",
    categories: [],
    uploaders: [
      { mid: 70001, name: "星野奏" },
      { mid: 70002, name: "K-時計君" },
      { mid: 70003, name: "丸山彩也是加把劲骑士" },
    ],
    songs: [
      {
        id: "s_sn",
        title: "SUPER NOVA",
        artists: ["765PRO ALLSTARS"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
    ],
    videos: [
      {
        id: "v_sn_p1",
        songId: "s_sn",
        bvid: "BV1SUPER01aa",
        cid: 11,
        page: 1,
        title: "SUPER NOVA",
        partTitle: "unit live ver",
        uploaderMid: 70001,
        durationSec: 228,
        vocal: "on",
        available: true,
        priority: 10,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_sn_p2",
        songId: "s_sn",
        bvid: "BV1SUPER01aa",
        cid: 12,
        page: 2,
        title: "SUPER NOVA",
        partTitle: "SUPER NOVA",
        uploaderMid: 70001,
        durationSec: 225,
        vocal: "off",
        available: true,
        priority: 5,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_sn_long",
        songId: "s_sn",
        bvid: "BV1SUPER02bb",
        cid: 13,
        page: 31,
        title:
          "【日K投屏/罗马音假名双语字幕】偶像大师灰姑娘女孩多P全收录纯K练歌自制合集（持续更新中）",
        partTitle: "SUPER NOVA (M@STER VERSION) Off Vocal 无导唱完整版",
        uploaderMid: 70003,
        durationSec: 226,
        vocal: "off",
        available: true,
        priority: 2,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_sn_single",
        songId: "s_sn",
        bvid: "BV1SUPER03cc",
        cid: 14,
        page: 1,
        title: "【ニコカラ】SUPER NOVA (Off Vocal)",
        partTitle: "",
        uploaderMid: 70002,
        durationSec: 230,
        vocal: "off",
        available: true,
        priority: 1,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_cg_p29",
        songId: null,
        bvid: "BV1CAOGU01aa",
        cid: 29,
        page: 29,
        title: "纯K投屏教程之草菇烧笋制作",
        partTitle: "ゴキゲンParty Night",
        uploaderMid: 70002,
        durationSec: 258,
        vocal: "off",
        available: true,
        priority: 0,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_cg_p30",
        songId: null,
        bvid: "BV1CAOGU01aa",
        cid: 30,
        page: 30,
        title: "纯K投屏教程之草菇烧笋制作",
        partTitle: "ミツボシ☆☆★",
        uploaderMid: 70002,
        durationSec: 252,
        vocal: "off",
        available: true,
        priority: 0,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
    ],
  };
  await partTitlePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: partTitleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({ status: 401, json: { error: "未登录" } });
    return route.continue();
  });

  await partTitlePage.goto(origin + "/");
  await partTitlePage.locator("article[data-track-id=s_sn]").waitFor();
  await partTitlePage.locator("[data-toggle-resources=s_sn]").click();

  const p1Row = partTitlePage.locator("[data-resource-id=v_sn_p1]");
  const p2Row = partTitlePage.locator("[data-resource-id=v_sn_p2]");
  await p1Row
    .locator(".resource-main")
    .getByText("SUPER NOVA", { exact: true })
    .waitFor();
  await p1Row
    .locator(".resource-part")
    .getByText("unit live ver", { exact: true })
    .waitFor();
  await p2Row
    .locator(".resource-main")
    .getByText("SUPER NOVA", { exact: true })
    .waitFor();
  assert.equal(await p2Row.locator(".resource-part").count(), 0);
  const p2Meta = await p2Row.locator(".resource-meta-text").textContent();
  assert(p2Meta?.includes("P2"), p2Meta);

  // 复制分享文本：有独立分 P 时带「总标题 · 分 P」，同名时不重复
  await p1Row
    .locator("button.video-copy[aria-label='复制视频完整分享文本']")
    .click();
  await p2Row
    .locator("button.video-copy[aria-label='复制视频完整分享文本']")
    .click();
  const copied = await partTitlePage.evaluate(() => window.__copiedTexts);
  assert.equal(copied.length, 2);
  assert(copied[0].startsWith("【SUPER NOVA · unit live ver】 "), copied[0]);
  assert(copied[1].startsWith("【SUPER NOVA】 "), copied[1]);

  // 未关联歌曲合集分 P：卡片主标题为视频总标题，副行含 P 号与分 P 标题，搜分 P 标题仍能找到对应卡片
  const p29Card = partTitlePage.locator("article[data-track-id=v_cg_p29]");
  const p30Card = partTitlePage.locator("article[data-track-id=v_cg_p30]");
  await p29Card
    .locator("h2")
    .getByText("纯K投屏教程之草菇烧笋制作", { exact: true })
    .waitFor();
  await p30Card
    .locator("h2")
    .getByText("纯K投屏教程之草菇烧笋制作", { exact: true })
    .waitFor();
  const p29Meta = await p29Card.locator(".track-unattached-meta").textContent();
  assert(p29Meta?.includes("未关联歌曲"), p29Meta);
  assert(p29Meta?.includes("P29"), p29Meta);
  assert(p29Meta?.includes("ゴキゲンParty Night"), p29Meta);
  const p30Meta = await p30Card.locator(".track-unattached-meta").textContent();
  assert(p30Meta?.includes("P30"), p30Meta);
  assert(p30Meta?.includes("ミツボシ☆☆★"), p30Meta);

  // 桌面与手机统一：有独立分 P 标题时分 P 标题独立占一行；单 P 和同名分 P 不多出一行
  const singleRow = partTitlePage.locator("[data-resource-id=v_sn_single]");
  const longRow = partTitlePage.locator("[data-resource-id=v_sn_long]");
  assert.equal(await singleRow.locator(".resource-part-line").count(), 0);
  assert.equal(await p2Row.locator(".resource-part-line").count(), 0);
  const desktopLines = await longRow.evaluate((el) => {
    const main = el.querySelector(".resource-main").getBoundingClientRect();
    const part = el.querySelector(".resource-part").getBoundingClientRect();
    return {
      mainBottom: main.bottom,
      partTop: part.top,
      partWidth: part.width,
    };
  });
  assert(
    desktopLines.partTop >= desktopLines.mainBottom - 1 &&
      desktopLines.partWidth > 0,
    "desktop part title should sit on its own visible line: " +
      JSON.stringify(desktopLines),
  );

  // 手机 390px：长总标题 + 长分 P 标题时分 P 标题可见且宽不为 0、UP 主单行不拆行、单 P 不多出一行、页面无横向滚动
  await partTitlePage.setViewportSize({ width: 390, height: 844 });
  await partTitlePage.locator("[data-toggle-resources=v_cg_p29]").click();
  const cgRow = partTitlePage.locator("[data-resource-id=v_cg_p29]");
  await cgRow.waitFor();
  const mobileLong = await longRow.evaluate((el) => {
    const main = el.querySelector(".resource-main").getBoundingClientRect();
    const part = el.querySelector(".resource-part").getBoundingClientRect();
    const up = el.querySelector(".meta-uploader");
    const upRect = up.getBoundingClientRect();
    const wide = el.querySelector(".wide-only");
    return {
      mainBottom: main.bottom,
      partTop: part.top,
      partWidth: part.width,
      upLines: up.getClientRects().length,
      upHeight: upRect.height,
      wideDisplay: wide ? getComputedStyle(wide).display : null,
    };
  });
  assert(
    mobileLong.partTop >= mobileLong.mainBottom - 1 && mobileLong.partWidth > 0,
    "mobile long part title must remain visible on its own line: " +
      JSON.stringify(mobileLong),
  );
  assert.equal(mobileLong.upLines, 1, JSON.stringify(mobileLong));
  assert.equal(mobileLong.wideDisplay, "none", JSON.stringify(mobileLong));
  const cgUploader = await cgRow.locator(".meta-uploader").evaluate((el) => ({
    lines: el.getClientRects().length,
    text: el.textContent,
  }));
  assert.equal(cgUploader.lines, 1, JSON.stringify(cgUploader));
  assert.equal(await singleRow.locator(".resource-part-line").count(), 0);
  const mobileOverflow = await partTitlePage.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  assert(
    mobileOverflow.sw <= mobileOverflow.cw + 2,
    "catalog part-title overflowed at 390px: " + JSON.stringify(mobileOverflow),
  );

  // 搜分 P 标题「ゴキゲンParty Night」，仍能找到对应未关联卡片且排除其他卡片
  await partTitlePage.setViewportSize({ width: 1200, height: 844 });
  await partTitlePage.locator("#search").fill("ゴキゲンParty Night");
  await partTitlePage
    .locator("article[data-track-id=s_sn]")
    .waitFor({ state: "detached" });
  await p30Card.waitFor({ state: "detached" });
  await p29Card.waitFor();

  assert.deepEqual(partTitleErrors, []);
  await partTitlePage.close();

  // 编辑模式下拖动资源行到歌曲卡片：单条与批量移动、撤回、保存提交 songId、不接收未关联卡片和原歌曲、非编辑模式不可拖、与侧栏拖人声共存
  const dragMovePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const dragMoveErrors = [];
  dragMovePage.on("pageerror", (error) => dragMoveErrors.push(error.message));
  const dragMoveSubmitted = [];
  let dragMoveLibrary = {
    version: "1",
    categories: [],
    uploaders: [{ mid: 90001, name: "星野奏" }],
    songs: [
      {
        id: "s_drag_a",
        title: "Texting you",
        artists: ["歌手甲"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
      {
        id: "s_drag_b",
        title: "目标歌曲 B",
        artists: ["歌手乙"],
        aliases: [],
        keywords: [],
        note: "",
        categoryIds: [],
        groupId: null,
        status: "active",
        updatedAt: stamp,
      },
    ],
    videos: [
      {
        id: "v_drag_a1",
        songId: "s_drag_a",
        bvid: "BV1DRAG0001aa",
        cid: 101,
        page: 1,
        title: "Texting you 原唱",
        partTitle: "",
        uploaderMid: 90001,
        durationSec: 210,
        vocal: "on",
        available: true,
        priority: 10,
        status: "reviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_drag_u1",
        songId: null,
        bvid: "BV1DRAG0002bb",
        cid: 102,
        page: 1,
        title: "Texting You 未关联版 1",
        partTitle: "",
        uploaderMid: 90001,
        durationSec: 205,
        vocal: "off",
        available: true,
        priority: 0,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
      {
        id: "v_drag_u2",
        songId: null,
        bvid: "BV1DRAG0003cc",
        cid: 103,
        page: 1,
        title: "Texting You 未关联版 2",
        partTitle: "",
        uploaderMid: 90001,
        durationSec: 208,
        vocal: "unknown",
        available: true,
        priority: 0,
        status: "unreviewed",
        keywords: [],
        sourceTags: [],
        updatedAt: stamp,
      },
    ],
  };
  await dragMovePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: dragMoveLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/changes") {
      const body = route.request().postDataJSON();
      dragMoveSubmitted.push(body.changes);
      const nextVideos = dragMoveLibrary.videos.map((v) => {
        const update = body.changes.find(
          (c) => c.type === "video.update" && c.id === v.id,
        );
        return update ? { ...v, ...update.data } : v;
      });
      dragMoveLibrary = {
        ...dragMoveLibrary,
        version: String(Number(dragMoveLibrary.version) + 1),
        videos: nextVideos,
      };
      return route.fulfill({ json: { version: dragMoveLibrary.version } });
    }
    return route.continue();
  });

  await dragMovePage.goto(origin + "/");
  await dragMovePage.locator("article[data-track-id=s_drag_a]").waitFor();
  await dragMovePage.locator("[data-toggle-resources=s_drag_a]").click();
  const dragRowA1 = dragMovePage.locator("[data-resource-id=v_drag_a1]");
  await dragRowA1.waitFor();

  // 非编辑模式下资源行不可拖
  assert.equal(await dragRowA1.getAttribute("draggable"), null);

  // 进入编辑模式：资源行可拖
  await dragMovePage.locator("[data-edit-mode]").click();
  await dragMovePage.locator("[data-save-edit]").waitFor();
  assert.equal(await dragRowA1.getAttribute("draggable"), "true");

  // 展开未关联卡片，准备测试拖放边界
  await dragMovePage.locator("[data-toggle-resources=v_drag_u1]").click();
  await dragMovePage.locator("[data-toggle-resources=v_drag_u2]").click();
  const dragRowU1 = dragMovePage.locator("[data-resource-id=v_drag_u1]");
  const dragRowU2 = dragMovePage.locator("[data-resource-id=v_drag_u2]");
  await dragRowU1.waitFor();
  await dragRowU2.waitFor();

  const cardA = dragMovePage.locator("article[data-track-id=s_drag_a]");
  const cardB = dragMovePage.locator("article[data-track-id=s_drag_b]");
  const cardU1 = dragMovePage.locator("article[data-track-id=v_drag_u1]");

  // 拖到未关联卡片、拖回自己所在的歌，均不生效
  await dragRowA1.dragTo(cardU1);
  assert.equal(
    await dragMovePage.locator("[data-undo-edit]").isDisabled(),
    true,
  );
  await dragRowA1.dragTo(cardA);
  assert.equal(
    await dragMovePage.locator("[data-undo-edit]").isDisabled(),
    true,
  );

  // 拖资源到另一首歌：挂过去并可撤回
  await dragRowA1.dragTo(cardB);
  await dragMovePage.locator("[data-toggle-resources=s_drag_b]").click();
  await cardB.locator("[data-resource-id=v_drag_a1]").waitFor();
  assert.equal(await cardA.locator("[data-resource-id=v_drag_a1]").count(), 0);
  await dragMovePage.locator("[data-undo-edit]").click();
  await cardA.locator("[data-resource-id=v_drag_a1]").waitFor();

  // 批量选中两个未关联资源，拖其中一个到「Texting you」上一起移过去
  await dragMovePage.getByRole("button", { name: "批量选择" }).click();
  await dragMovePage.locator("[data-batch-video=v_drag_u1]").check();
  await dragMovePage.locator("[data-batch-video=v_drag_u2]").check();
  await dragRowU1.dragTo(cardA);
  await cardU1.waitFor({ state: "detached" });
  await dragMovePage
    .locator("article[data-track-id=v_drag_u2]")
    .waitFor({ state: "detached" });
  await cardA.locator("[data-resource-id=v_drag_u1]").waitFor();
  await cardA.locator("[data-resource-id=v_drag_u2]").waitFor();

  // 侧栏拖人声到资源行上仍然正常生效
  await dragMovePage.getByRole("button", { name: "退出批量" }).click();
  const vocalOnFacet = dragMovePage.locator('[data-drag-filter="vocal:on"]');
  await vocalOnFacet.waitFor();
  await vocalOnFacet.dragTo(cardA.locator("[data-resource-id=v_drag_u2]"));

  // 保存更改：提交这两个资源的 songId 改动与侧栏拖入的人声改动
  await dragMovePage.locator("[data-save-edit]").click();
  await dragMovePage.locator("[data-save-edit]").waitFor({ state: "detached" });
  assert.equal(dragMoveSubmitted.length, 1);
  const songIdUpdates = dragMoveSubmitted[0]
    .filter((c) => c.type === "video.update" && c.data.songId === "s_drag_a")
    .map((c) => c.id)
    .sort();
  assert.deepEqual(songIdUpdates, ["v_drag_u1", "v_drag_u2"]);
  const u2Update = dragMoveSubmitted[0].find(
    (c) => c.type === "video.update" && c.id === "v_drag_u2",
  );
  assert.equal(u2Update?.data.vocal, "on");

  assert.deepEqual(dragMoveErrors, []);
  await dragMovePage.close();

  // 审核页单条多 P 资源：长总标题下分 P 标题独立成行且可见（桌面与 390px）、信息行不重复 P 号、单 P 与同名分 P 不多出一行、页面无横向滚动
  const reviewPartLinePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const reviewPartLineErrors = [];
  reviewPartLinePage.on("pageerror", (error) =>
    reviewPartLineErrors.push(error.message),
  );
  await reviewPartLinePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "StarFX",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/review/queue")
      return route.fulfill({
        json: {
          version: "1",
          reports: [],
          excludedCounts: { songs: 0, videos: 0 },
          songs: [
            {
              id: "s_guren",
              title: "紅蓮の弓矢",
              artists: ["Linked Horizon"],
              aliases: [],
              keywords: [],
              note: "",
              categoryIds: [],
              groupId: null,
              status: "active",
              updatedAt: stamp,
            },
          ],
          uploaders: [{ mid: 80001, name: "K-時計君" }],
          videos: [
            {
              id: "v_rev_p3",
              songId: "s_guren",
              bvid: "BV1g3yKBLECo",
              cid: 303,
              page: 3,
              title:
                "【ニコカラ】紅蓮の弓矢『进击的巨人第一季OP1 | HiRes·4K60帧 | 罗马音·假名·中日双语字幕 | 纯K投屏自制版』",
              partTitle: "off 和声版",
              uploaderMid: 80001,
              durationSec: 316,
              vocal: "unknown",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
            {
              id: "v_rev_single",
              songId: "s_guren",
              bvid: "BV1SINGLE01a",
              cid: 304,
              page: 1,
              title: "【ニコカラ】紅蓮の弓矢 (Off Vocal)",
              partTitle: "",
              uploaderMid: 80001,
              durationSec: 312,
              vocal: "off",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
            {
              id: "v_rev_same_p2",
              songId: "s_guren",
              bvid: "BV1SAME0002b",
              cid: 305,
              page: 2,
              title: "SUPER NOVA",
              partTitle: "SUPER NOVA",
              uploaderMid: 80001,
              durationSec: 225,
              vocal: "off",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
            {
              id: "v_rev_grp_1",
              songId: null,
              bvid: "BV1GROUP001c",
              cid: 306,
              page: 1,
              title: "纯K投屏合集测试",
              partTitle: "only my railgun",
              uploaderMid: 80001,
              durationSec: 256,
              vocal: "on",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
            {
              id: "v_rev_grp_2",
              songId: null,
              bvid: "BV1GROUP001c",
              cid: 307,
              page: 2,
              title: "纯K投屏合集测试",
              partTitle: "God knows...",
              uploaderMid: 80001,
              durationSec: 279,
              vocal: "off",
              available: true,
              priority: 0,
              status: "unreviewed",
              keywords: [],
              sourceTags: [],
              updatedAt: stamp,
            },
          ],
        },
      });
    return route.continue();
  });

  await reviewPartLinePage.goto(origin + "/review/unreviewed");
  const p3Item = reviewPartLinePage.locator("[data-review-item=v_rev_p3]");
  const singleItem = reviewPartLinePage.locator(
    "[data-review-item=v_rev_single]",
  );
  const sameP2Item = reviewPartLinePage.locator(
    "[data-review-item=v_rev_same_p2]",
  );
  await p3Item.waitFor();
  await singleItem.waitFor();
  await sameP2Item.waitFor();

  // 单 P 与同名分 P 不多出一行；同名分 P 的信息行保留 P2，独立分 P 行的信息行不重复 P3
  assert.equal(await singleItem.locator(".item-part-line").count(), 0);
  assert.equal(await sameP2Item.locator(".item-part-line").count(), 0);
  const sameP2Bvid = await sameP2Item.locator(".bvid").textContent();
  assert(sameP2Bvid?.includes("P2"), sameP2Bvid);
  const p3Bvid = await p3Item.locator(".bvid").textContent();
  assert.equal(p3Bvid?.trim(), "BV1g3yKBLECo");
  await p3Item
    .locator(".item-part-page")
    .getByText("P3", { exact: true })
    .waitFor();
  await p3Item
    .locator(".item-part")
    .getByText("off 和声版", { exact: true })
    .waitFor();

  // 按 P 分组展开后仍用原有分 P 样式，不额外出现 .item-part-line
  await reviewPartLinePage
    .locator('[data-toggle-group="BV1GROUP001c"]')
    .click();
  const grpPart1 = reviewPartLinePage.locator("[data-review-item=v_rev_grp_1]");
  await grpPart1.waitFor();
  assert.equal(await grpPart1.locator(".item-part-line").count(), 0);

  // 桌面 1200px 与手机 390px：长总标题下分 P 标题在独立行可见且宽不为 0，页面无横向滚动
  for (const width of [1200, 390]) {
    await reviewPartLinePage.setViewportSize({ width, height: 844 });
    const geom = await p3Item.evaluate((el) => {
      const title = el.querySelector(".item-title").getBoundingClientRect();
      const part = el.querySelector(".item-part").getBoundingClientRect();
      return {
        titleBottom: title.bottom,
        partTop: part.top,
        partWidth: part.width,
      };
    });
    assert(
      geom.partTop >= geom.titleBottom - 1 && geom.partWidth > 0,
      "review single part line not visible below title at " +
        width +
        ": " +
        JSON.stringify(geom),
    );
    const overflow = await reviewPartLinePage.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    }));
    assert(
      overflow.sw <= overflow.cw + 2,
      "review page overflowed at " + width + ": " + JSON.stringify(overflow),
    );
  }

  assert.deepEqual(reviewPartLineErrors, []);
  await reviewPartLinePage.close();

  // 状态页完整扫描标记（方案 A）：排队胶囊区分完整与日常、390px 长名字截短名字保留标记、后台任务与最近动态标出完整扫描且旧记录与日常不显示、无横向滚动
  const statusFullScanPage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  const statusFullScanErrors = [];
  statusFullScanPage.on("pageerror", (error) =>
    statusFullScanErrors.push(error.message),
  );
  await statusFullScanPage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library")
      return route.fulfill({ json: sampleLibrary });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/users/session")
      return route.fulfill({ status: 401, json: { error: "未登录" } });
    if (url.pathname === "/api/status")
      return route.fulfill({
        json: {
          ...statusPayload,
          running: [
            {
              id: "run_full_live",
              kind: "subscription",
              label: "グラスワンダ",
              status: "running",
              progress: {
                pages: 12,
                created: 6,
                known: 284,
                failed: 0,
                full: true,
              },
              videoCount: 6,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: null,
            },
            {
              id: "run_daily_live",
              kind: "subscription",
              label: "星野奏",
              status: "running",
              progress: {
                pages: 1,
                created: 1,
                known: 12,
                failed: 0,
                full: false,
              },
              videoCount: 1,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: null,
            },
          ],
          queuedSubscriptions: [
            { name: "K·時計君", full: true },
            { name: "星野奏", full: false },
            {
              name: "丸山彩也是加把劲骑士（ACG日语卡拉OK字幕搬运频道长期更新合集）",
              full: true,
            },
          ],
          recent: [
            {
              id: "run_recent_full",
              kind: "subscription",
              label: "グラスワンダ",
              status: "done",
              progress: { created: 14, known: 412, failed: 0, full: true },
              videoCount: 14,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: stamp,
            },
            {
              id: "run_recent_daily",
              kind: "subscription",
              label: "星野奏",
              status: "done",
              progress: { created: 2, known: 18, failed: 0, full: false },
              videoCount: 2,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: stamp,
            },
            {
              id: "run_recent_legacy",
              kind: "subscription",
              label: "右代宫初音",
              status: "done",
              progress: { created: 1, known: 9, failed: 0 },
              videoCount: 1,
              error: null,
              startedAt: stamp,
              updatedAt: stamp,
              finishedAt: stamp,
            },
          ],
        },
      });
    return route.continue();
  });

  await statusFullScanPage.goto(origin + "/status");
  await statusFullScanPage
    .locator("[data-run=run_full_live] .full-scan-label")
    .getByText("完整扫描", { exact: true })
    .waitFor();
  assert.equal(
    await statusFullScanPage
      .locator("[data-run=run_daily_live] .full-scan-label")
      .count(),
    0,
  );
  await statusFullScanPage
    .locator("[data-recent-run=run_recent_full] .full-scan-label")
    .getByText("完整扫描", { exact: true })
    .waitFor();
  assert.equal(
    await statusFullScanPage
      .locator("[data-recent-run=run_recent_daily] .full-scan-label")
      .count(),
    0,
  );
  assert.equal(
    await statusFullScanPage
      .locator("[data-recent-run=run_recent_legacy] .full-scan-label")
      .count(),
    0,
  );

  const pills = statusFullScanPage.locator("[data-queued-subscriptions] li");
  assert.equal(await pills.count(), 3);
  await pills
    .nth(0)
    .locator(".queue-mode")
    .getByText("完整", { exact: true })
    .waitFor();
  assert.equal(await pills.nth(1).locator(".queue-mode").count(), 0);
  await pills
    .nth(2)
    .locator(".queue-mode")
    .getByText("完整", { exact: true })
    .waitFor();

  // 390px 窄屏：长名字胶囊截短的是名字，右侧「完整」标记仍在胶囊内完整显示，页面无横向滚动
  await statusFullScanPage.setViewportSize({ width: 390, height: 844 });
  const longPillGeom = await pills.nth(2).evaluate((el) => {
    const pill = el.getBoundingClientRect();
    const nameEl = el.querySelector(".queue-name");
    const modeEl = el.querySelector(".queue-mode");
    const mode = modeEl.getBoundingClientRect();
    return {
      pillRight: pill.right,
      nameTruncated: nameEl.scrollWidth > nameEl.clientWidth,
      modeWidth: mode.width,
      modeRight: mode.right,
      modeClipped: modeEl.scrollWidth > modeEl.clientWidth + 1,
    };
  });
  assert.equal(longPillGeom.nameTruncated, true, JSON.stringify(longPillGeom));
  assert(longPillGeom.modeWidth > 0, JSON.stringify(longPillGeom));
  assert.equal(longPillGeom.modeClipped, false, JSON.stringify(longPillGeom));
  assert(
    longPillGeom.modeRight <= longPillGeom.pillRight + 1,
    JSON.stringify(longPillGeom),
  );
  const fullScanOverflow = await statusFullScanPage.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  assert(
    fullScanOverflow.sw <= fullScanOverflow.cw + 2,
    "status full-scan page overflowed at 390px: " +
      JSON.stringify(fullScanOverflow),
  );

  assert.deepEqual(statusFullScanErrors, []);
  await statusFullScanPage.close();

  // 6. 编辑者添加资源触发曲库重新载入后，顶部审核角标随状态接口刷新
  const badgePage = await browser.newPage({
    viewport: { width: 1200, height: 844 },
    reducedMotion: "reduce",
  });
  let badgeReviewTotal = 3;
  let badgeLibraryVersion = 1;
  let badgeLibraryReads = 0;
  await badgePage.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/src/runtime-config.json")
      return route.fulfill({ json: { mode: "ecs", apiBase: "/api" } });
    if (url.pathname === "/api/library") {
      badgeLibraryReads++;
      return route.fulfill({
        json: { ...sampleLibrary, version: String(badgeLibraryVersion) },
      });
    }
    if (url.pathname === "/api/status")
      return route.fulfill({
        json: {
          ...statusPayload,
          catalog: { ...statusPayload.catalog, reviewTotal: badgeReviewTotal },
        },
      });
    if (url.pathname === "/api/users/session")
      return route.fulfill({
        json: {
          username: "badgeAdmin",
          role: "admin",
          bilibili_mid: null,
          bilibili_name: null,
        },
      });
    if (url.pathname === "/api/favorites")
      return route.fulfill({ json: { itemIds: [] } });
    if (url.pathname === "/api/favorite-collections")
      return route.fulfill({ json: { collections: [], favorites: [] } });
    if (url.pathname === "/api/resource-preferences")
      return route.fulfill({ json: {} });
    if (url.pathname === "/api/reports") return route.fulfill({ json: [] });
    if (url.pathname === "/api/submissions")
      return route.fulfill({
        json: {
          results: [
            {
              bvid: "BV1ab411c7m1",
              cid: 101,
              page: 1,
              status: "created",
              id: "v_badge_new",
              title: "新增资源 KTV",
              multipart: false,
              updatedAt: stamp,
              suggestedSongId: null,
              candidates: [],
            },
          ],
        },
      });
    return route.continue();
  });
  await badgePage.goto(origin + "/");
  await badgePage
    .locator("[data-page=review]")
    .getByText("3", { exact: true })
    .waitFor();
  badgeReviewTotal = 4;
  badgeLibraryVersion = 2;
  await badgePage.locator("[data-add-resources]").click();
  const badgeAddDialog = badgePage.getByRole("dialog", { name: "添加" });
  await badgeAddDialog.waitFor();
  await badgeAddDialog.getByRole("textbox").fill("BV1ab411c7m1");
  await badgeAddDialog
    .getByRole("button", { name: "收录", exact: true })
    .click();
  await badgePage.getByRole("dialog", { name: "关联歌曲" }).waitFor();
  await badgePage
    .locator("[data-page=review]")
    .getByText("4", { exact: true })
    .waitFor();
  assert(badgeLibraryReads >= 2, "曲库重新载入后刷新审核角标");
  await badgePage.close();

  console.log(
    "Root catalog, dialog and add-resources contracts passed: explicit and passive dismissal, draft and pending protection, focus and safe confirmation, songs linked only on request.",
  );
} finally {
  await browser?.close();
  await vite.close();
}
