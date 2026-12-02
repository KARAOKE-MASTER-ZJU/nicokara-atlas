import { toCatalog } from "#atlas-server/dist/modules/metadata/sources/llfans/selection.js";
import test from "node:test";
import assert from "node:assert/strict";
import { cleanSongs } from "#atlas-server/dist/modules/metadata/sources/llfans/review/strict-selection.js";
import { validateCatalog } from "#atlas-server/dist/domains/metadata/metadata.js";

const artist = (id, count) => ({
  id,
  displayName: `Group ${id}`,
  artistConfigurationCastSet: {
    id,
    characterCasts: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`,
      characterId: String(i),
      title: "CV",
      cast: { id: String(i), fullName: `CV ${i}` },
    })),
    artistConfiguration: {
      id,
      artist: { id, name: `Group ${id}` },
      characters: Array.from({ length: count + 2 }, (_, i) => ({
        id: String(i),
        fullName: `Member ${i}`,
        member: { id: String(i) },
      })),
      supportingCasts: [],
    },
  },
});
const dictionary = {
  artistVariants: [artist("a", 3), artist("b", 1)],
  seriesList: [{ id: "1", name: "Series" }],
};
const version = (
  id,
  artistVariantId,
  isOriginal = true,
  date = "2020-01-01",
) => ({
  id,
  name: null,
  subtitleString: "",
  artistVariantId,
  isOriginal,
  discTracks: [
    {
      id,
      disc: {
        id,
        discographyVersion: {
          id,
          name: null,
          discography: { id, name: "Release", releasedAt: date },
        },
      },
    },
  ],
});
const song = (id, versions) => ({
  id,
  name: "完整！　曲名☆ (長い表記)",
  seriesIds: [1],
  releasedOn: "2020-01-01",
  songVersions: versions,
});
const evidence = (s) =>
  Object.fromEntries(
    s.map((s) => [
      s.id,
      {
        versions: Object.fromEntries(
          s.songVersions.map((v) => [
            v.id,
            {
              status: "original",
              source_url: "https://ll-fans.jp/data/song/" + s.id,
            },
          ]),
        ),
      },
    ]),
  );
test("unknown cover status quarantines a whole song; isOriginal does not authorize import", () => {
  const r = cleanSongs([song("1", [version("1", "a")])], dictionary);
  assert.equal(r.records.length, 0);
  assert.equal(r.reviews.length, 1);
});
test("count exact cast set; keep largest version and do not assemble casts across versions", () => {
  const s = [song("1", [version("1", "a"), version("2", "b")])];
  const r = cleanSongs(s, dictionary, evidence(s));
  assert.equal(r.records[0].actual_singer_count, 3);
  assert.equal(r.records[0].actual_members.length, 3);
  assert.equal(r.merged.length, 1);
  assert.equal(r.records[0].title, s[0].name);
});
test("same title different song IDs stays separate; original solo stays", () => {
  const s = [song("1", [version("1", "b")]), song("2", [version("2", "b")])];
  const r = cleanSongs(s, dictionary, evidence(s));
  assert.equal(r.records.length, 2);
  assert.equal(r.merged.length, 0);
});
test("exclude confirmed cover before largest-version selection", () => {
  const s = [song("1", [version("1", "a"), version("2", "b")])],
    e = evidence(s);
  e["1"].versions["1"].status = "cover";
  const r = cleanSongs(s, dictionary, e);
  assert.equal(r.records[0].version_id, "2");
  assert.equal(r.excluded[0].reason, "cover");
});
test("equal counts prefer source original version then earlier release; ambiguous tie quarantines", () => {
  const s = [
    song("1", [
      version("1", "b", false, "2010-01-01"),
      version("2", "b", true, "2020-01-01"),
    ]),
  ];
  assert.equal(
    cleanSongs(s, dictionary, evidence(s)).records[0].version_id,
    "2",
  );
  s[0].songVersions[0].isOriginal = true;
  assert.equal(
    cleanSongs(s, dictionary, evidence(s)).records[0].version_id,
    "1",
  );
  s[0].songVersions[1].discTracks[0].disc.discographyVersion.discography.releasedAt =
    "2010-01-01";
  assert.equal(
    cleanSongs(s, dictionary, evidence(s)).reviews[0].reasons[0],
    "equally_ranked_versions",
  );
});
test("catalog with selected members validates against existing importer", () => {
  const s = [song("1", [version("1", "a")])],
    r = cleanSongs(s, dictionary, evidence(s));
  validateCatalog(toCatalog(r.records, r.reviews, new Date().toISOString()));
});
