import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { join, resolve, relative, sep } from "node:path";
import {
  discCandidates,
  selectSong,
} from "#atlas-server/dist/modules/metadata/sources/fuji/review/recording-selection.js";
import { FujiClient } from "#atlas-server/dist/modules/metadata/sources/fuji/client.js";
const p = (id) => ({
  tax_id: id,
  type: "idol",
  name: `歌手${id}`,
  cv: `CV${id}`,
  link: `https://fujiwarahaji.me/idol/${id}`,
});
const row = { song_id: 90000001, name: "完整（原文）歌名", music_type: "cg" };
const disc = (tracks, setlist = true) => ({
  tax_id: 90000001,
  type: "disc",
  name: "唱片",
  link: "https://fujiwarahaji.me/disc/90000001",
  setlist,
  song: tracks,
});
const track = (members, flag = ["orig"]) => ({ ...row, member: members, flag });
const detail = (members) => ({ member: members, disc: [] });
test("separate solo markers never become a choir, including setlist=false", () => {
  for (const mode of [true, false]) {
    const r = discCandidates(
      disc(
        [
          track([
            { ...p(1), solo: true },
            { ...p(2), solo: true },
          ]),
        ],
        mode,
      ),
    );
    assert.equal(r.candidates.length, 2);
    assert.ok(r.candidates.every((c) => c.members.length === 1));
    assert.notEqual(r.candidates[0].localKey, r.candidates[1].localKey);
  }
});
test("group roster and unordered ensemble are insufficient", () => {
  for (const d of [
    disc([
      {
        ...track(null),
        unit: [{ type: "unit", tax_id: 1, name: "组合", member: [p(1), p(2)] }],
      },
    ]),
    disc([track([p(1), p(2)])], false),
    disc([{ ...track([p(1)]), unit: [{ member: [p(1), p(2)] }] }]),
  ]) {
    const r = discCandidates(d);
    assert.equal(r.candidates.length, 0);
    assert.equal(r.issues.length, 1);
  }
});
test("largest proven original is selected; a song-level union is not a version", () => {
  const r = discCandidates(disc([track([p(1)]), track([p(1), p(2), p(3)])]));
  const selected = selectSong(
    row,
    detail([p(1), p(2), p(3)]),
    r.candidates,
    [],
  );
  assert.equal(selected.selected.members.length, 3);
  assert.equal(
    selectSong(row, detail([p(1), p(2), p(3), p(4)]), r.candidates, []).pending,
    true,
  );
  assert.equal(selectSong(row, detail([p(1), p(2)]), [], []).pending, true);
});
test("missing discs, unknown original status and unexplained rows block selection", () => {
  const r = discCandidates(disc([track([p(1), p(2)])]));
  assert.equal(
    selectSong(row, detail([p(1), p(2)]), r.candidates, [], {
      missingDiscs: ["2"],
    }).pending,
    true,
  );
  assert.equal(
    selectSong(row, detail([p(1), p(2)]), r.candidates, [], {
      unmatchedDiscs: ["2"],
    }).pending,
    true,
  );
  const unknown = discCandidates(disc([track([p(1), p(2)], [])]));
  assert.equal(
    selectSong(row, detail([p(1), p(2)]), unknown.candidates, []).pending,
    true,
  );
});
test("orig absence does not mean cover; original solo and explicit short flags survive", () => {
  const r = discCandidates(disc([track([p(1)], [])]));
  assert.ok(selectSong(row, detail([p(1)]), r.candidates, []).selected);
  assert.equal(
    selectSong(
      { ...row, music_type: "cover" },
      detail([p(1)]),
      r.candidates,
      [],
    ).excluded,
    "cover",
  );
  const off = discCandidates(disc([track([p(1)], ["offvocal"])]));
  assert.equal(off.candidates.length, 0);
});
test("unknown full-length/release tiebreak is pending; known full length wins", () => {
  const r = discCandidates(disc([track([p(1)]), track([p(2)])]));
  assert.equal(
    selectSong(row, detail([p(1), p(2)]), r.candidates, []).pending,
    true,
  );
  const candidates = r.candidates.map((c, i) => ({ ...c, full: i === 0 }));
  assert.equal(
    selectSong(row, detail([p(1), p(2)]), candidates, []).selected.members[0]
      .tax_id,
    1,
  );
});
test("same title source IDs remain separate and directory-only coverage is explicit", () => {
  const c = discCandidates(
    disc([track([p(1)]), { ...track([p(1)]), song_id: 90000002 }]),
  );
  const one = selectSong(
    row,
    null,
    c.candidates.filter((c) => c.songId === String(row.song_id)),
    [],
    { directoryComplete: true },
  );
  assert.ok(one.selected);
  assert.equal(c.candidates[1].songId, "90000002");
});
test("HTTP persistent cache, inflight dedup, 429 and immediate 403 stop", async () => {
  await mkdir("outputs", { recursive: true });
  const out = await mkdtemp(join(resolve("outputs"), "fuji-check-")),
    original = globalThis.fetch;
  assert(
    !relative(resolve("outputs"), out).split(sep).includes(".."),
    "Test cleanup stays in workspace",
  );
  try {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ ...row, type: "music" }), {
        status: 200,
      });
    };
    const c = new FujiClient(out, { delay: 0 });
    await Promise.all([c.get("music", 90000001), c.get("music", 90000001)]);
    assert.equal(calls, 1);
    const resumed = new FujiClient(out, { delay: 0 });
    await resumed.get("music", 90000001);
    assert.equal(calls, 1);
    assert.equal(resumed.stats.cacheHits.music, 1);
    let attempts = 0;
    globalThis.fetch = async () =>
      ++attempts === 1
        ? new Response("", { status: 429, headers: { "Retry-After": "0" } })
        : new Response(JSON.stringify(disc([])), { status: 200 });
    await c.get("tax", 90000001);
    assert.equal(attempts, 2);
    globalThis.fetch = async () => new Response("forbidden", { status: 403 });
    await assert.rejects(c.get("music", 90000002), /challenge_or_403/);
    assert.equal(c.blocked, true);
    assert.equal(
      JSON.parse(await readFile(join(out, "STOP.json"), "utf8")).status,
      403,
    );
    await assert.rejects(c.get("music", 90000003), /Access stopped/);
  } finally {
    globalThis.fetch = original;
    await rm(out, { recursive: true, force: true });
  }
});
