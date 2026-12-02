import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planDirectory,
  labels,
} from "#atlas-server/dist/modules/metadata/sources/fuji/directory.js";
import {
  extractEvidence,
  pickCredits,
} from "#atlas-server/dist/modules/metadata/sources/fuji/credits.js";
import { sync } from "#atlas-server/dist/modules/metadata/sources/fuji/sync.js";
import { mergeFujiLibrary } from "#atlas-server/dist/modules/metadata/sources/fuji/library.js";
import { pageUnitIds } from "#atlas-server/dist/modules/metadata/sources/fuji/unit-page.js";

test("only the song's explicit unit row supplies unit IDs, including when the row is empty", () => {
  const link = (id) =>
    `<a href="https://fujiwarahaji.me/unit/${id}/">group</a>`;
  const table = (label, value) =>
    `<table><tr><th>${label}</th><td>${value}</td></tr></table>`;
  const related = table("関連楽曲", link(9));
  const otherLinks =
    '<a href="/unit/5">relative</a><a data-href="https://fujiwarahaji.me/unit/6/">placeholder</a>';
  assert.deepEqual(
    pageUnitIds(
      related +
        table("<span>ユニット</span>", link(12) + otherLinks + link(34)) +
        link(10),
    ),
    ["12", "34"],
  );
  assert.deepEqual(
    pageUnitIds(table("ユニット", "") + table("ユニット", link(9))),
    [],
  );
});

test("directory keeps distinct source IDs despite identical titles, excludes cover/remix and explicit deletions", () => {
  const list = [
    { song_id: 2, name: "A", music_type: "as" },
    { song_id: 1, name: "A", music_type: "ml" },
    { song_id: 3, name: "A (別曲)", music_type: "as" },
    { song_id: 4, name: "B", music_type: "cover" },
    { song_id: 5, name: "C", music_type: "remix" },
    { song_id: 6, name: "D", music_type: "joint" },
  ];
  assert.deepEqual(
    planDirectory(list, [6]).directory.map((s) => s.song_id),
    [1, 2, 3],
  );
});
test("event-wide members and unordered disc members are not track singers; empty unit remains credit", () => {
  const p = { type: "idol", tax_id: 1, name: "A" },
    unit = { type: "unit", tax_id: 2, name: "G", member: null };
  const e = extractEvidence(
    {
      url: "https://api.fujiwarahaji.me/v4/tax?id=4",
      data: {
        type: "disc",
        tax_id: 4,
        setlist: false,
        member: [p],
        song: [{ song_id: 9, member: [p], unit: [unit] }],
      },
    },
    9,
  );
  assert.equal(e.length, 1);
  const picked = pickCredits(e);
  assert.equal(picked.members.length, 0);
  assert.equal(picked.credits[0].name, "G");
});
test("offline source import preserves same-title compositions, repeatability, manual edits and resources", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "fuji-sync-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await mkdir(join(out, "raw"));
  const rows = [
    { song_id: 194, name: "メッセージ", music_type: "cg" },
    { song_id: 5729, name: "メッセージ", music_type: "sc" },
    { song_id: 8538, name: "DRIVE A LIVE", music_type: "sidem" },
  ].map((row) => ({
    ...row,
    link: `https://fujiwarahaji.me/music/${row.music_type}/${row.song_id}`,
  }));
  const cache = async (kind, id, data) =>
    writeFile(
      join(out, "raw", `${kind}-${id}.json`),
      JSON.stringify({
        url: `https://api.fujiwarahaji.me/v4/${kind === "list" ? "list?type=" : "music?id="}${id}`,
        time: Date.now(),
        collectedAt: new Date().toISOString(),
        data,
      }),
    );
  await cache("list", "music", rows);
  for (const row of rows)
    await cache("music", row.song_id, {
      ...row,
      type: "music",
      member: [
        {
          type: "idol",
          tax_id: row.song_id,
          name: row.song_id === 8538 ? "315 ALLSTARS" : `Singer ${row.song_id}`,
        },
      ],
    });
  const result = await sync({ out, offline: true });
  assert.equal(result.songs.length, 3);
  const repeated = await sync({ out, offline: true });
  assert.equal(repeated.report.reusedSongDetails, 3);
  assert.equal(repeated.report.stats.cacheHits.music, 0);
  assert.deepEqual(repeated.songs, result.songs);
  await cache(
    "list",
    "music",
    rows.map((row) =>
      row.song_id === 5729 ? { ...row, name: "メッセージ（更新）" } : row,
    ),
  );
  const renamed = await sync({ out, offline: true });
  assert.equal(renamed.report.reusedSongDetails, 2);
  assert.equal(renamed.report.stats.cacheHits.music, 1);
  assert.equal(
    renamed.songs.find((song) => song.songId === "5729").title,
    "メッセージ（更新）",
  );
  const full = await sync({ out, offline: true, mode: "full" });
  assert.equal(full.report.reusedSongDetails, 0);
  assert.equal(full.report.stats.cacheHits.music, 3);
  const fixture = JSON.parse(
    await readFile("tests/fixtures/published-library.json", "utf8"),
  );
  const a = mergeFujiLibrary(fixture, result.songs);
  assert.equal(a.report.addedTracks, 3);
  assert.equal(a.report.addedVersions, 3);
  assert.deepEqual(
    Array.from(
      a.library.tags.filter((t) => t.id.startsWith("fujiwarahaji:series:")),
      (t) => t.name,
    ).sort(),
    ["cg", "sc", "sidem"].map((type) => labels[type]).sort(),
  );
  assert(!a.library.tags.some((t) => t.id.startsWith("fujiwarahaji:unit:")));
  const oldUnit = structuredClone(a.library);
  oldUnit.tags.push({
    id: "fujiwarahaji:unit:4135",
    name: "315 ALLSTARS",
    category: "系列与组合",
    scope: "track",
    aliases: [],
    status: "active",
  });
  oldUnit.tracks
    .find((t) => t.id === "fujiwarahaji:music:8538")
    .tagIds.push("fujiwarahaji:unit:4135");
  const migrated = mergeFujiLibrary(oldUnit, result.songs, result.songs);
  assert(
    !migrated.library.tags.some((t) => t.id.startsWith("fujiwarahaji:unit:")),
  );
  assert.equal(
    migrated.library.versions.find(
      (v) => v.id === "fujiwarahaji:associated:8538",
    ).displayName,
    "315 ALLSTARS",
  );
  const b = mergeFujiLibrary(a.library, result.songs, result.songs);
  assert.deepEqual(b.library, a.library);
  assert.equal(b.report.addedTracks, 0);
  const modified = structuredClone(a.library);
  const id = `fujiwarahaji:music:${result.songs[0].songId}`;
  modified.tracks.find((t) => t.id === id).title = "人工修改";
  const c = mergeFujiLibrary(modified, result.songs, result.songs);
  assert.equal(c.library.tracks.find((t) => t.id === id).title, "人工修改");
  assert.equal(
    JSON.stringify(c.library.videos),
    JSON.stringify(fixture.videos),
  );
});
