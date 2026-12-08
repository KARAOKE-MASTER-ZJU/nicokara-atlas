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
  const query = page.getByRole("searchbox", { name: "搜索歌曲或资源" });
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
  await query.clear();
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
  console.log(
    "Root catalog and dialog contracts passed: explicit and passive dismissal, draft and pending protection, focus and safe confirmation.",
  );
} finally {
  await browser?.close();
  await vite.close();
}
