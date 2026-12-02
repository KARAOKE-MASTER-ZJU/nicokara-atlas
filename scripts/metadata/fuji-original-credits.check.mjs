import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
const dir = "outputs/idolmaster-originals/";
const data = JSON.parse(
  await fs.readFile(dir + "original-credits.json", "utf8"),
);
const membership = JSON.parse(
  await fs.readFile(dir + "series-membership-evidence.json", "utf8"),
);
test("current deduplicated songs are all represented; orig is not a fabricated first-release date", () => {
  assert.equal(data.songs.length, 2026);
  assert.equal(new Set(data.songs.map((s) => s.title)).size, 2026);
  assert.ok(
    data.songs.every(
      (s) =>
        !["cover", "remix"].includes(s.musicType) &&
        s.firstReleaseDate === null &&
        s.firstReleasePerformerNames.length === 0,
    ),
  );
  assert.equal(data.report.httpCalls, 0);
});
test("candidate names and actual members have independent recorded evidence", async () => {
  for (const s of data.songs) {
    assert.ok(
      s.originalCandidates.every(
        (c) =>
          c.setlist &&
          c.flags.includes("orig") &&
          !c.flags.includes("offvocal"),
      ),
    );
    if (s.originalCandidates.length !== 1) {
      assert.equal(s.sourceOriginalPerformerNames.length, 0);
      assert.equal(s.actualMemberCount, null);
      continue;
    }
    const c = s.originalCandidates[0];
    assert.deepEqual(s.sourceOriginalPerformerNames, [
      ...c.units.map((u) => u.name),
      ...c.members.map((p) => p.name),
    ]);
    if (s.actualMemberCount != null) {
      assert.equal(c.actualCandidates.length, 1);
      assert.equal(s.actualMemberCount, s.sourceOriginalMembers.length);
      assert.deepEqual(s.sourceOriginalMembers, c.actualCandidates[0].members);
    }
  }
  assert.equal(
    data.report.uniqueSourceOriginalCredits,
    data.songs.filter((s) => s.sourceOriginalPerformerNames.length).length,
  );
});
test("765AS versus Million membership is distinguished using source unit IDs", () => {
  assert.equal(membership.asMemberIds.length, 13);
  assert.equal(membership.millionMemberIds.length, 52);
  assert.ok(
    membership.asMemberIds.every((id) =>
      membership.millionMemberIds.includes(id),
    ),
  );
  const cryst = data.songs.find((s) => s.sourceSongId === "5323");
  assert.deepEqual(
    new Set(cryst.jointParticipation.originalMarked.series),
    new Set([
      "765AS",
      "シンデレラガールズ",
      "ミリオンライブ！",
      "シャイニーカラーズ",
      "SideM",
    ]),
  );
});
test("joint original projects remain separate from later versions and omitted song-level members", () => {
  const joint = data.songs.filter((s) => s.musicType === "joint");
  assert.equal(joint.length, 16);
  const voyager = joint.find((s) => s.sourceSongId === "4411");
  assert.ok(voyager.jointParticipation.originalMarked.series.includes("SideM"));
  const session = joint.find((s) => s.sourceSongId === "4072");
  assert.ok(
    !session.jointParticipation.originalMarked.series.includes("ラブライブ！"),
  );
  assert.ok(
    session.jointParticipation.allAssociated.series.includes("ラブライブ！"),
  );
  const sp = joint.find((s) => s.sourceSongId === "12152");
  assert.equal(sp.jointParticipation.originalMarked.series.length, 0);
  assert.ok(
    sp.jointParticipation.allAssociated.series.includes("学園アイドルマスター"),
  );
});
