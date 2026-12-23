import test from "node:test";
import assert from "node:assert/strict";
import { findCollector } from "../src/sources/index.ts";

const db = (id, title, type = "選抜", credit = "センター") => `<tr>
  <td><a href="../song/song-detail.php?id=${id}">${title}</a></td>
  <td>${type}</td><td>2026.12.2</td><td><a>${credit}</a></td></tr>`;
// N46DB 的行可以省略结束标签，乃木坂的罗马字也可以与曲名在同一格。
const row = (code, title, group = "", date = "2026.12.02", roman = "") =>
  `<tr><td>1</td><td>${group}</td><td><a href="../song.php?songcode=${code}">${title}</a><br><i>${roman}</i></td><td>${date}</td>`;
function fixture() {
  const pages = new Map([
    ["1", db(1, "夏のFree&amp;Easy") + db(7, "水玉模様", "ソロ", "生駒 里奈")],
    ["2", db(2, "サイレントマジョリティー")],
    ["3", db(3, "ひらがなけやき")],
    ["5", db(5, "キュン")],
    ["6", db(6, "What&#039;s &quot;KAZOKU&quot;?")],
    [
      "/songs/all-songs-list.php",
      row("s001a", "夏のFree&Easy") +
        row("d001a", "Audition", "坂道選抜").replace("../song", "../saka/song"),
    ],
    [
      "/hinatazaka46/songs/all-songs-list.php",
      row("s001a", "キュン", "日向坂46", "2019.03.27", "Kyun") +
        row("a001a", "ひらがなけやき", "けやき坂46") +
        row("s019a", "アーカイブ", "日向坂46"),
    ],
    [
      "/sakurazaka46/songs/all-songs-list.php",
      row("sk01a", "サイレントマジョリティー", "", "2016.04.06") +
        row("sk02g", "ひらがなけやき", "", "2016.08.10") +
        row("s001a", 'What’s "KAZOKU"?') +
        row("a001a", "Overture"),
    ],
  ]);
  const http = {
    async text(url) {
      const u = new URL(url);
      return pages.get(u.searchParams.get("id") || u.pathname);
    },
  };
  const run = (context) =>
    findCollector("sakamichi").collect(http, () => {}, context);
  return { pages, run };
}

test("坂道系合并旧团跨页复收，保留独唱署名和罗马字，排除序曲", async () => {
  const { run } = fixture();
  const { songs } = await run();
  assert.equal(songs.length, 8);
  const byTitle = (t) => songs.find((s) => s.title === t);
  assert.deepEqual(byTitle("夏のFree&Easy").artists, ["乃木坂46"]);
  assert.deepEqual(byTitle("水玉模様").artists, ["乃木坂46", "生駒 里奈"]);
  assert.deepEqual(byTitle("ひらがなけやき").categories, [
    ["坂道系", "けやき坂46"],
  ]);
  assert.deepEqual(byTitle("キュン").aliases, ["Kyun"]);
  assert.deepEqual(byTitle("Audition").artists, ["坂道選抜"]);
  assert.equal(byTitle("Overture"), undefined);
});

test("日向坂预告曲转入主站后沿用原编号，页面失效时中止", async () => {
  const { run, pages } = fixture();
  const prefix = "n46db:hinatazaka46:s019a";
  const original = (await run()).songs.find((s) => s.title === "アーカイブ");
  assert.equal(original.ref, prefix);
  pages.set("5", pages.get("5") + db(8, "アーカイブ"));
  const { songs } = await run({
    known: async (p) => new Set([prefix].filter((v) => v.startsWith(p))),
  });
  assert.deepEqual(
    songs.filter((s) => s.title === "アーカイブ").map((s) => s.ref),
    [prefix],
  );
  pages.set("6", "<html>error</html>");
  await assert.rejects(run(), /櫻坂46/);
});
