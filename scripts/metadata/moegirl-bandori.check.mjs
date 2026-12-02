import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMoegirlList,
  parseMoegirlExtra,
  collectMoegirlBandori,
} from "#atlas-server/dist/modules/metadata/sources/bandori/providers/moegirl.js";
const list = `<template><table><tr><th rowspan="2">ID</th><th rowspan="2">歌曲名称</th><th colspan="2">难度</th><th rowspan="2">原唱</th><th rowspan="2">备注</th></tr><tr><th>EZ</th><th>EX</th></tr><tr><td>8 MV</td><td><span>空色デイズ</span><sup>[1]</sup></td><td>5</td><td>26</td><td><a>中川翔子</a></td><td>备注</td></tr></table><table><tr><th>歌曲名称</th><th>演唱</th></tr><tr><td>Unsafe</td><td>Poppin'Party</td></tr></table></template>`;
const extra = `<template><div><h2 id="song">Song</h2></div><div class="moe-infobox infobox3"><div><div><span>曲名</span></div><div>Song &amp; Friends</div></div><div><div>演唱</div><div>Cover×Original</div></div><div><div>原唱</div><div>MYTH &amp; ROID</div></div></div><div class="moe-infobox"><div><div>曲名</div><div>No original</div></div><div><div>演唱</div><div>Cover band</div></div></div></template>`;
test("parses inert template, rowspan/colspan and entities; ignores performer and footnote columns", () => {
  const records = parseMoegirlList(list);
  assert.equal(records.length, 1);
  assert.equal(records[0].sourceSongId, "8");
  assert.equal(records[0].sourceTitle, "空色デイズ");
  assert.equal(records[0].sourceCredit, "中川翔子");
  const additional = parseMoegirlExtra(extra);
  assert.equal(additional.length, 1);
  assert.equal(additional[0].sourceTitle, "Song & Friends");
  assert.equal(additional[0].sourceCredit, "MYTH & ROID");
  assert(additional[0].sourceUrl.endsWith("#song"));
});
test("page failure preserves successful independent evidence and reports source failure", async () => {
  const client = {
    verifyPolicy: async () => {},
    request: async (url) => {
      if (url.includes("%E9%A2%9D")) throw Error("503");
      return { data: list, collectedAt: "2026-10-13" };
    },
  };
  const result = await collectMoegirlBandori("unused", { client });
  assert.equal(result.records.length, 1);
  assert.equal(result.failures[0].source, "extra");
});
test("access policy failure or changed page never supplies unverified/stale credit evidence", async () => {
  const client = {
    verifyPolicy: async () => {
      throw Error("policy");
    },
    request: async () => {
      throw Error("must not fetch");
    },
  };
  assert.equal(
    (await collectMoegirlBandori("unused", { client })).records.length,
    0,
  );
  const changed = await collectMoegirlBandori("unused", {
    client: {
      verifyPolicy: async () => {},
      request: async () => ({ data: "<html>Challenge</html>" }),
    },
  });
  assert.equal(changed.records.length, 0);
  assert.equal(changed.failures.length, 2);
});
