import test from "node:test";
import assert from "node:assert/strict";
import { findCollector } from "../src/sources/index.ts";

const db = (id, title, type = "選抜", credit = "センター") => `<tr>
  <td><a href="../song/song-detail.php?id=${id}">${title}</a></td>
  <td>${type}</td><td>2026.12.2</td><td><a>${credit}</a></td></tr>`;
function fixture() {
  const pages = new Map([
    ["1", db(1, "夏のFree&amp;Easy") + db(7, "水玉模様", "ソロ", "生駒 里奈")],
    ["2", db(2, "サイレントマジョリティー") + db(8, "Overture")],
    ["3", db(3, "ひらがなけやき")],
    ["5", db(5, "キュン")],
    ["6", db(6, "What&#039;s &quot;KAZOKU&quot;?")],
  ]);
  const http = {
    text: async (url) => pages.get(new URL(url).searchParams.get("id")),
  };
  const run = () => findCollector("sakamichi").collect(http, () => {});
  return { pages, run };
}

test("坂道系按来源分团，保留独唱署名，排除序曲", async () => {
  const { run } = fixture();
  const { songs } = await run();
  assert.deepEqual(
    songs.map((s) => [s.title, s.artists]),
    [
      ["夏のFree&Easy", ["乃木坂46"]],
      ["水玉模様", ["乃木坂46", "生駒 里奈"]],
      ["サイレントマジョリティー", ["欅坂46"]],
      ["ひらがなけやき", ["けやき坂46"]],
      ["キュン", ["日向坂46"]],
      ['What\'s "KAZOKU"?', ["櫻坂46"]],
    ],
  );
  assert.equal(songs[3].ref, "sakamichidb:music:3");
  assert.deepEqual(songs[3].categories, [["坂道系", "けやき坂46"]]);
});

test("坂道系有一个团的页面失效时整次中止", async () => {
  const { run, pages } = fixture();
  pages.set("6", "<html>error</html>");
  await assert.rejects(run(), /櫻坂46/);
});
