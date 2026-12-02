import assert from "node:assert/strict";
import test from "node:test";
import {
  parseSongCsv,
  songCsvTemplate,
} from "../../apps/web/src/domain/entry/song-csv.ts";
import { recordSongs } from "../../apps/web/src/domain/entry/record-songs.ts";
import { saveSubscriptionSources } from "../../apps/web/src/domain/schedules/save-subscriptions.ts";

test("歌曲 CSV 按模板保留引号和逗号，只跳过无歌名的记录", () => {
  const raw =
    songCsvTemplate +
    '"主题曲, 下半段","歌手甲、歌手乙",企划,组合\r\n"她说""好""",,,\n,只有歌手,,';
  assert.deepEqual(parseSongCsv(raw), [
    {
      title: "主题曲, 下半段",
      performer: "歌手甲、歌手乙",
      project: "企划",
      group: "组合",
    },
    { title: '她说"好"', performer: "", project: "", group: "" },
  ]);
  assert.deepEqual(parseSongCsv("这首歌曲,歌手"), [
    { title: "这首歌曲", performer: "歌手", project: "", group: "" },
  ]);
});

test("录入重名歌曲先待核对，保留独立原唱并复用曲库已有标签", () => {
  const original = {
    tracks: [
      { id: "original", title: "星图", aliases: ["星图回声"], tagIds: [] },
    ],
    versions: [
      {
        id: "original-version",
        trackId: "original",
        displayName: "星图歌手",
        tagIds: ["performer-original"],
      },
    ],
    tags: [
      {
        id: "project",
        name: "星图企划",
        aliases: ["星图计划"],
        category: "企划",
        scope: "track",
      },
      { id: "series", name: "星图系列", category: "シリーズ", scope: "track" },
      {
        id: "performer-original",
        name: "星图歌手",
        category: "performer",
        scope: "songVersion",
      },
    ],
    videos: [],
  };
  const added = recordSongs(
    original,
    [
      {
        title: " 星图回声 ",
        performer: "星图歌手、星图歌手",
        project: "星图计划",
        group: "星图系列",
      },
      { title: "新歌", performer: "", project: "", group: "" },
    ],
    () => crypto.randomUUID(),
  );
  assert.deepEqual(added.result, { added: 2, pending: 1 });
  const newSong = added.document.tracks.find(
    (track) => track.title === "星图回声",
  );
  assert.deepEqual(newSong.importReview, {
    status: "pending",
    candidateIds: ["original"],
  });
  assert.deepEqual(
    new Set(newSong.tagIds),
    new Set(["project", "series", "song-title-review", "new-recorded-song"]),
  );
  const singer = added.document.versions.find(
    (version) => version.trackId === newSong.id,
  );
  assert.equal(singer.displayName, "星图歌手");
  assert.deepEqual(singer.tagIds, ["performer-original"]);
  assert.equal(original.tracks.length, 1);
  assert.equal(original.versions[0].trackId, "original");
});

test("批量订阅部分成功时保留失败来源，重试不会再提交已受理的来源", async () => {
  const persisted = [];
  let available = false;
  async function save(source) {
    if (source === "later" && !available) throw new Error("暂时无法保存");
    persisted.push(source);
  }
  const first = await saveSubscriptionSources([" ok ", "later", "ok"], save);
  assert.deepEqual(first, {
    saved: 1,
    pending: ["later"],
    problems: ["暂时无法保存"],
  });
  available = true;
  const retry = await saveSubscriptionSources(first.pending, save);
  assert.deepEqual(retry, { saved: 1, pending: [], problems: [] });
  assert.deepEqual(persisted, ["ok", "later"]);
});
