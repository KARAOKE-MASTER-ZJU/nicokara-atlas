import test from "node:test";
import assert from "node:assert/strict";
import { mergeLlFansLibrary } from "#atlas-server/dist/modules/metadata/sources/llfans/library.js";
import { selectLlFans } from "#atlas-server/dist/modules/metadata/sources/llfans/selection.js";
import { splitLlFansSingers } from "#atlas-server/dist/modules/metadata/sources/llfans/credits.js";
const selected = (id, name = "歌手名") => ({
  song_id: String(id),
  title: `完整歌名 ${id}！`,
  performer: { name, variant_id: "1" },
  series: [
    { id: "1", name: "ラブライブ！" },
    { id: "2", name: "ラブライブ！サンシャイン!!" },
  ],
});
const empty = () => ({ tracks: [], versions: [], videos: [], tags: [] });
test("LL singer tags split Japanese comma only; × stays part of the name; reimport migrates old combined tag", () => {
  assert.deepEqual(
    splitLlFansSingers(" 高坂穂乃果、南ことり 、高坂穂乃果、A×B"),
    ["高坂穂乃果", "南ことり", "A×B"],
  );
  const source = selected(1, "高坂穂乃果、南ことり、A×B");
  const old = {
    tracks: [
      {
        id: "llfans:track:1",
        title: source.title,
        aliases: [],
        note: "",
        tagIds: [],
      },
    ],
    versions: [
      {
        id: "llfans:selected:1",
        trackId: "llfans:track:1",
        displayName: source.performer.name,
        note: "",
        tagIds: ["performer-old"],
      },
    ],
    tags: [
      {
        id: "performer-old",
        name: source.performer.name,
        scope: "songVersion",
        category: "performer",
        aliases: [],
        status: "active",
      },
    ],
    videos: [],
  };
  const migrated = mergeLlFansLibrary(old, [source], [source]).library;
  const names = migrated.versions[0].tagIds.map(
    (id) => migrated.tags.find((t) => t.id === id).name,
  );
  assert.deepEqual(Array.from(names), ["高坂穂乃果", "南ことり", "A×B"]);
  assert(!migrated.tags.some((t) => t.id === "performer-old"));
  assert.deepEqual(
    mergeLlFansLibrary(migrated, [source], [source]).library,
    migrated,
  );
});
test("LL library is numeric ordered, complete titles and unnumbered singer; series belongs to tracks", () => {
  const { library } = mergeLlFansLibrary(empty(), [
    selected(10),
    selected(2),
    selected(1),
  ]);
  assert.deepEqual(
    Array.from(library.tracks, (t) => t.id),
    ["llfans:track:1", "llfans:track:2", "llfans:track:10"],
  );
  assert.equal(library.tracks[0].title, "完整歌名 1！");
  assert.equal(library.versions[0].displayName, "歌手名");
  assert.equal(
    library.tags.filter((t) => t.category === "系列与组合").length,
    2,
  );
  assert(library.tracks.every((t) => t.tagIds.includes("llfans:series:2")));
});
test("repeat is idempotent, source changes update, human titles and resources survive", () => {
  const source = [selected(1)];
  const a = mergeLlFansLibrary(empty(), source).library;
  assert.deepEqual(mergeLlFansLibrary(a, source, source).library, a);
  a.tracks[0].title = "人工歌名";
  a.tracks[0].note = "人工备注";
  a.versions[0].note = "版本备注";
  a.videos.push({
    id: "video",
    songVersionId: a.versions[0].id,
    title: "已有资源",
    url: "https://example.com/video",
    tagIds: [],
    note: "",
  });
  const updated = selected(1, "新歌手");
  updated.title = "来源新名称";
  const r = mergeLlFansLibrary(a, [updated], source);
  assert.equal(r.library.tracks[0].title, "人工歌名");
  assert.equal(r.library.tracks[0].note, "人工备注");
  assert.equal(r.library.versions[0].displayName, "新歌手");
  assert.equal(r.library.videos.length, 1);
  assert.equal(r.library.videos[0].songVersionId, "llfans:selected:1");
  assert.equal(r.report.manualOverrides.length, 1);
});
test("LL title changes when it has no human override; missing source songs do not delete saved resources", () => {
  const old = [selected(1), selected(2)],
    a = mergeLlFansLibrary(empty(), old).library;
  const update = selected(1);
  update.title = "来源新名称";
  const r = mergeLlFansLibrary(a, [update], old);
  assert.equal(r.library.tracks[0].title, "来源新名称");
  assert.equal(r.library.tracks.length, 2);
  assert.deepEqual(r.report.sourceRemovedIds, ["2"]);
});
test("catalog selection keeps the smallest named vocal version, numeric song order and explicit LL exclusions", () => {
  const dictionary = {
    artistVariants: [
      {
        id: "singer",
        displayName: "歌手名",
        artistConfigurationCastSet: { id: "cast" },
      },
    ],
    seriesList: [{ id: "1", name: "ラブライブ！" }],
  };
  const version = (id, artistVariantId = "singer", subtitleString = "") => ({
    id,
    artistVariantId,
    subtitleString,
    discTracks: [],
  });
  const song = (id, songVersions) => ({
    id,
    name: `完整歌名 ${id}！`,
    seriesIds: ["1"],
    songVersions,
  });
  const songs = [
    song("10", [version("9007199254740993"), version("9007199254740992")]),
    song("2", [version("20")]),
    song("1", [
      version("19"),
      version("11"),
      version("1", null, "Off Vocal"),
      version("2", "unresolved"),
    ]),
    song("249", [version("249")]),
    song("625", [version("625")]),
    song("3", [version("30", null, "Off Vocal")]),
  ];
  const before = structuredClone(songs),
    r = selectLlFans(songs, dictionary, "2026-10-17T00:00:00Z");
  assert.deepEqual(
    r.selected.map((s) => [s.song_id, s.version_id]),
    [
      ["1", "11"],
      ["2", "20"],
      ["10", "9007199254740992"],
    ],
  );
  assert.deepEqual(
    r.excluded.map((s) => s.song_id),
    ["249", "625"],
  );
  assert.deepEqual(
    r.reviews.map((s) => s.song_id),
    ["3"],
  );
  assert(r.catalog.tracks.every((t) => t.songType === null));
  assert.deepEqual(songs, before);
});
