import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanBandoriTitle,
  cleanedOriginalRows,
  excludeTaggedBandoriTracks,
} from "#atlas-server/dist/modules/metadata/sources/bandori/originals/titles.js";
import { splitBandoriPerformerCredits } from "#atlas-server/dist/modules/metadata/sources/bandori/performers.js";
test("recognised square and round labels, fullwidth brackets and stacked tags are removed", () => {
  for (const label of [
    "[原曲]",
    "[FULL]",
    "（コラボver）",
    "（3Dライブモード対応）",
    "[超高難易度 新SPECIAL]",
    "(パラレルver.)",
    "[期間限定 SPECIAL]",
    "(English Version)",
    "(MyGO!!!!! ver.)",
    "(月島まりなver.)",
    "(パスパレver.)",
    "［FULL］",
  ])
    assert.equal(cleanBandoriTitle(`${label} 歌名`).title, "歌名");
  assert.equal(
    cleanBandoriTitle("[FULL] 歌名（3Dライブモード対応）").title,
    "歌名",
  );
});
test("real title parentheses and unrecognised brackets remain; empty titles do not disappear", () => {
  for (const title of [
    "Hey-day狂騒曲（カプリチオ）",
    "二重の虹(ダブル レインボウ)",
    "最高(さあ行こう)！",
    "Excellent (Hey, Let's Go!)",
    "[unknown] song",
  ])
    assert.equal(cleanBandoriTitle(title).title, title);
  assert.equal(cleanBandoriTitle("[FULL]").emptyResult, true);
});
test("tagged rows are excluded entirely; ordinary rows and real parentheses remain intact", () => {
  const tracks = [
    "Song",
    "[FULL] Song",
    "Song (English Version)",
    "Song",
    "Mystic Light Quest",
  ].map((title, i) => ({ id: `t${i}`, title, source: { id: `s${i}` } }));
  const versions = tracks.map((t, i) => ({
    id: `v${i}`,
    trackId: t.id,
    performerIds: [i === 3 ? "other" : "band"],
    vocalistIds: [],
  }));
  const result = excludeTaggedBandoriTracks({
    tracks,
    versions,
    performers: [
      { id: "band", name: "Band" },
      { id: "other", name: "Other" },
    ],
    reviews: [],
  });
  assert.equal(result.catalog.tracks.length, 2);
  assert.equal(result.excluded.length, 3);
  assert.deepEqual(
    result.catalog.versions.map((v) => v.id),
    ["v0", "v3"],
  );
  const rendered = cleanedOriginalRows(result.catalog);
  assert.equal(rendered.rows.length, 2);
  assert.equal(rendered.audit.length, 2);
  const formal = {
    tracks: [{ id: "formal", title: "二重の虹(ダブル レインボウ)" }],
    versions: [],
    performers: [],
    reviews: [],
  };
  assert.deepEqual(
    excludeTaggedBandoriTracks(formal).catalog.tracks,
    formal.tracks,
  );
});
test("Moenotes displays the group only, while structured singer evidence remains", () => {
  const c = {
    tracks: [{ id: "t", title: "Song", source: { id: "s" } }],
    versions: [
      { id: "v", trackId: "t", performerIds: ["band"], vocalistIds: ["voice"] },
    ],
    performers: [
      { id: "band", name: "MyGO!!!!!" },
      { id: "voice", name: "高松 燈" },
    ],
  };
  const r = cleanedOriginalRows(c);
  assert.equal(r.rows[0].singerDisplay, "MyGO!!!!!");
  assert.deepEqual(r.rows[0].vocalistIds, ["voice"]);
});
test("database separates explicit × components, retains nicknames and does not mutate source data", () => {
  const s = { id: "s", sourceId: "1" };
  const c = {
    performers: [
      {
        id: "group",
        projectId: "bang-dream",
        name: "Poppin'Party",
        kind: "group",
        source: s,
      },
      {
        id: "combined",
        projectId: "bang-dream",
        name: "Poppin'Party×蘭×彩",
        kind: "group",
        source: s,
      },
    ],
    versions: [{ performerIds: ["combined"] }],
  };
  const output = splitBandoriPerformerCredits(c);
  const names = new Map(output.performers.map((p) => [p.id, p.name]));
  assert.deepEqual(
    output.versions[0].performerIds.map((id) => names.get(id)).sort(),
    ["Poppin'Party", "彩", "蘭"].sort(),
  );
  assert.deepEqual(c.versions[0].performerIds, ["combined"]);
  assert.equal(output.performers.find((p) => p.name === "蘭").kind, null);
  assert.deepEqual(splitBandoriPerformerCredits(output), output);
});

test("recurring exclusion removes Aien Jihen by Laplus while retaining other titles and credits", () => {
  const c = {
    tracks: [
      { id: "lap", title: "合縁事変" },
      { id: "other", title: "合縁事変" },
      { id: "keep", title: "Other" },
    ],
    versions: [
      { id: "vl", trackId: "lap", performerIds: ["laplus"] },
      { id: "vo", trackId: "other", performerIds: ["band"] },
      { id: "vk", trackId: "keep", performerIds: ["laplus"] },
    ],
    performers: [
      { id: "laplus", name: "ラプラス・ダークネス" },
      { id: "band", name: "Band" },
    ],
    reviews: [],
  };
  const result = excludeTaggedBandoriTracks(c);
  assert.deepEqual(
    result.catalog.tracks.map((t) => t.id),
    ["other", "keep"],
  );
  assert.deepEqual(
    result.catalog.versions.map((v) => v.id),
    ["vo", "vk"],
  );
  assert.ok(
    result.excluded[0].labels.includes(
      "单独排除：合縁事変 - ラプラス・ダークネス",
    ),
  );
  assert.deepEqual(
    excludeTaggedBandoriTracks(result.catalog).catalog,
    result.catalog,
  );
});

test("Stellar Stellar collaboration stays excluded from recurring Bandori imports", () => {
  const c = {
    tracks: [
      { id: "stellar", title: "Stellar Stellar" },
      { id: "keep", title: "Other" },
    ],
    versions: [
      { id: "joint", trackId: "stellar", performerIds: ["ras"] },
      { id: "keep-v", trackId: "keep", performerIds: ["ras"] },
    ],
    performers: [{ id: "ras", name: "RAISE A SUILEN×星街すいせい" }],
    reviews: [],
  };
  const result = excludeTaggedBandoriTracks(c);
  assert.deepEqual(
    result.catalog.tracks.map((t) => t.id),
    ["keep"],
  );
  assert.deepEqual(
    result.catalog.versions.map((v) => v.id),
    ["keep-v"],
  );
  assert.equal(result.excluded[0].trackId, "stellar");
  assert.equal(c.tracks.length, 2);
});
