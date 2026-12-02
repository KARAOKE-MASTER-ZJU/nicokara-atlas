import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeLlFansLibrary } from "../../dist/domains/metadata/llfans-library.js";
import { mergeFujiLibrary } from "../../dist/domains/metadata/fuji-library.js";
import { remapLlPolicyReferences } from "../../dist/domains/metadata/llfans-policy.js";
import { jointSong } from "../../dist/domains/metadata/rules/llfans-policy.js";
const source = (id) => ({
  song_id: String(id),
  title: id === 594 ? jointSong.title : "Song " + id,
  performer: { name: id === 594 ? jointSong.performers.join("、") : "Singer" },
  series: [{ id: "1", name: "LL" }],
});
const fixture = () => ({
  tracks: [
    {
      id: "llfans:track:594",
      title: jointSong.title,
      aliases: ["LL alias"],
      note: "LL note",
      tagIds: [],
    },
    {
      id: "fujiwarahaji:music:5841",
      title: jointSong.title,
      aliases: ["Fuji alias"],
      note: "Fuji note",
      tagIds: [],
    },
    {
      id: "llfans:track:625",
      title: "广播体操",
      aliases: [],
      note: "",
      tagIds: [],
    },
    {
      id: "unrelated",
      title: jointSong.title,
      aliases: [],
      note: "manual",
      tagIds: [],
    },
  ],
  versions: [
    {
      id: "llfans:selected:594",
      trackId: "llfans:track:594",
      displayName: jointSong.performers.join("、"),
      note: "LL version note",
      tagIds: [],
    },
    {
      id: "fujiwarahaji:associated:5841",
      trackId: "fujiwarahaji:music:5841",
      displayName: jointSong.performers.slice(0, 3).join("、"),
      note: "Fuji version note",
      tagIds: [],
    },
    {
      id: "llfans:selected:625",
      trackId: "llfans:track:625",
      displayName: "高咲侑",
      note: "",
      tagIds: [],
    },
  ],
  tags: [],
  videos: [
    {
      id: "ll-video",
      songVersionId: "llfans:selected:594",
      title: "LL resource",
      url: "https://example.com/ll",
      note: "keep",
      tagIds: [],
    },
    {
      id: "fuji-video",
      songVersionId: "fujiwarahaji:associated:5841",
      title: "Fuji resource",
      url: "https://example.com/fuji",
      note: "keep too",
      tagIds: [],
    },
  ],
});
test("exclusions apply even to old importer inputs; joint song merges without losing resources", () => {
  const before = fixture(),
    serialized = JSON.stringify(before);
  const r = mergeLlFansLibrary(
    before,
    [source(249), source(625), source(594)],
    [source(594)],
  );
  assert.equal(JSON.stringify(before), serialized);
  assert(
    !r.library.tracks.some((t) =>
      [
        "llfans:track:249",
        "llfans:track:625",
        "fujiwarahaji:music:5841",
      ].includes(t.id),
    ),
  );
  const track = r.library.tracks.find((t) => t.id === "llfans:track:594");
  assert(track.additionalIds.includes("fujiwarahaji:music:5841"));
  assert(track.note.includes("Fuji note"));
  assert(track.aliases.includes("Fuji alias"));
  assert.equal(r.library.versions.length, 1);
  const v = r.library.versions[0];
  assert.equal(v.displayName, jointSong.performers.join("、"));
  assert.equal(v.tagIds.filter((id) => id.startsWith("performer-")).length, 7);
  assert(v.additionalIds.includes("fujiwarahaji:associated:5841"));
  assert(v.note.includes("Fuji version note"));
  assert.deepEqual(
    JSON.parse(JSON.stringify(r.library.videos)),
    before.videos.map((video) => ({
      ...video,
      songVersionId: "llfans:selected:594",
    })),
  );
  assert(r.library.tracks.some((t) => t.id === "unrelated"));
  assert.equal(r.report.policy.itemRemaps.length, 2);
  assert.equal(
    JSON.stringify(
      mergeLlFansLibrary(r.library, [source(594)], [source(594)]).library,
    ),
    JSON.stringify(r.library),
  );
});
test("later Fuji refresh cannot recreate duplicate track/version or downgrade seven singers", () => {
  const initial = mergeLlFansLibrary(
    fixture(),
    [source(594)],
    [source(594)],
  ).library;
  const song = {
    songId: "5841",
    title: jointSong.title,
    musicType: "joint",
    credits: jointSong.performers
      .slice(0, 3)
      .map((name, index) => ({ name, type: "idol", tax_id: index + 1 })),
    kind: "关联成员",
    sourceUrl: "https://fujiwarahaji.me/music/joint/5841",
    sourceUrls: ["https://api.fujiwarahaji.me/v4/music?id=5841"],
  };
  const r = mergeFujiLibrary(initial, [song], [song]).library;
  assert.equal(
    r.tracks.filter((t) => t.title === jointSong.title && t.id !== "unrelated")
      .length,
    1,
  );
  assert.equal(r.versions.length, 1);
  assert.equal(r.versions[0].displayName, jointSong.performers.join("、"));
  assert.equal(r.videos.length, 2);
  assert.equal(
    JSON.stringify(mergeFujiLibrary(r, [song], [song]).library),
    JSON.stringify(r),
  );
});
test("radio with resources requires explicit resource disposition rather than dropping videos", () => {
  const current = fixture();
  current.videos.push({
    id: "radio-video",
    songVersionId: "llfans:selected:625",
    title: "Radio",
    url: "https://example.com/radio",
    note: "",
    tagIds: [],
  });
  const before = JSON.stringify(current);
  assert.throws(
    () => mergeLlFansLibrary(current, [source(594)]),
    /广播体操已有资源/,
  );
  assert.equal(JSON.stringify(current), before);
});
test("favorite and metadata remaps occur through supplied transaction with duplicate-safe inserts", async () => {
  const result = mergeLlFansLibrary(fixture(), [source(594)]),
    calls = [];
  await remapLlPolicyReferences(
    {
      query: async (sql, args) => {
        calls.push({ sql, args });
        return { rows: [] };
      },
    },
    result.library,
    result.report.policy,
  );
  assert.equal(
    calls.filter((c) => c.sql.startsWith("INSERT INTO user_favorites")).length,
    2,
  );
  assert(
    calls
      .filter((c) => c.sql.startsWith("INSERT"))
      .every((c) => c.sql.includes("ON CONFLICT DO NOTHING")),
  );
  assert(
    calls.some(
      (c) =>
        c.args[0] === "fujiwarahaji:associated:5841" &&
        c.args[1] === "llfans:selected:594",
    ),
  );
});
