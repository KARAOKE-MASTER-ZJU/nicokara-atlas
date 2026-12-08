import test from "node:test";
import assert from "node:assert/strict";
import { indexCatalog } from "../../apps/web/src/domain/catalog/index.ts";
import { catalogForReading } from "../../apps/web/src/domain/catalog/snapshot.ts";
import {
  excludedSongs,
  reviewCounts,
  reviewQueue,
} from "../../apps/web/src/domain/review/queue.ts";
import {
  countCatalogTags,
  searchCatalog,
} from "../../apps/web/src/domain/catalog/search.ts";
import {
  countFilterOptions,
  makeFilterGroups,
} from "../../apps/web/src/domain/catalog/facets.ts";
import { parseRuntimeConfig } from "../../apps/web/src/services/api/runtime-config.ts";
import { bilibiliPlaybackTarget } from "../../apps/web/src/domain/catalog/playback.ts";

const tag = (id, name, scope, kind, group = null) => ({
  id,
  name,
  scope,
  kind,
  group,
  order: null,
  aliases: [],
  updatedAt: "",
});
const song = (id, title, artist, tagIds) => ({
  id,
  title,
  artist,
  tagIds,
  aliases: [],
  groupId: null,
  note: "",
  status: "active",
  updatedAt: "",
});
const video = (id, songId, title, tagIds, available = true) => ({
  id,
  songId,
  title,
  partTitle: "",
  tagIds,
  vocal: "unknown",
  available,
  status: "reviewed",
  priority: 0,
  url: "",
});
const catalog = indexCatalog({
  version: "1",
  tags: [
    tag("project-a", "企划 A", "song", "series", "企划"),
    tag("series-a", "组合 A", "song", "series", "系列与组合"),
    tag("series-b", "组合 B", "song", "series", "系列与组合"),
    {
      ...tag("performer-a", "歌手 A", "song", "performer"),
      aliases: ["Alias A"],
    },
    tag("performer-b", "歌手 B", "song", "performer"),
    tag("uploader-1", "上传者一", "video", "uploader"),
    tag("uploader-2", "上传者二", "video", "uploader"),
    tag("off", "Off Vocal", "video", "attribute", "人声"),
    tag("on", "On Vocal", "video", "attribute", "人声"),
    tag("pending-review", "待审核", "video", "attribute", "审核状态"),
  ],
  songs: [
    song("sa", "星图", "歌手 A", ["project-a", "series-a", "performer-a"]),
    song("sb", "星图续曲", "歌手 B", ["series-b", "performer-b"]),
    song("sc", "练习曲", "歌手 A", ["project-a", "series-a", "performer-a"]),
  ],
  videos: [
    video("a1", "sa", "星图伴奏 Off Vocal", ["off", "uploader-1"]),
    video("a2", "sa", "星图备用资源", ["off", "uploader-2"], false),
    video("a3", "sa", "星图人声版", ["on", "uploader-1", "pending-review"]),
    video("b1", "sb", "星图续曲伴奏", ["off", "uploader-1"]),
    video("c1", "sc", "练习曲示范", ["on", "uploader-1"]),
  ],
});

test("企划 / 系列取交集，其他筛选分区内取并集，不同分区必须匹配同一首歌及其资源", () => {
  const results = (...ids) => searchCatalog(catalog, "", ids);
  const songs = (...ids) => results(...ids).map(({ song }) => song.id);
  const videos = (...ids) =>
    results(...ids).flatMap(({ resources }) =>
      resources.map((resource) => resource.id),
    );
  // 企划和系列都要满足：用来找同时属于几个企划的歌（如点歌合战）
  assert.deepEqual(songs("project-a", "series-a"), ["sa", "sc"]);
  assert.deepEqual(songs("project-a", "series-b"), []);
  assert.deepEqual(
    songs("series-a", "performer-a", "performer-b", "off"),
    ["sa"],
    "歌手分区内仍是任选其一",
  );
  assert.deepEqual(videos("on", "off", "pending-review"), ["a3"]);
  assert.deepEqual(videos("uploader-1", "uploader-2", "off"), [
    "a1",
    "a2",
    "b1",
  ]);
  assert.deepEqual(videos("uploader-2", "on"), []);
});

test("同区选项可继续加选，只有属性区保留零结果行", () => {
  const count = (ids, query = "") =>
    countCatalogTags(catalog, searchCatalog(catalog, query, ids), true);
  const baseline = count([]);
  function options(dimension, ids, query = "") {
    const countsForGroup = countFilterOptions(
      catalog.tags,
      ids,
      count(ids, query),
      (next) => count(next, query),
    );
    return makeFilterGroups(
      catalog.tags,
      new Set(ids),
      "",
      dimension,
      baseline,
      { countsForGroup },
    ).flatMap((group) => group.labels);
  }
  const ids = (labels) => labels.map((label) => label.id);
  // 企划 / 系列取交集：已选「企划 A」时，和它没有共同歌曲的「组合 B」不再列出
  assert.deepEqual(ids(options("series", ["project-a"])), [
    "project-a",
    "series-a",
  ]);
  assert.deepEqual(
    ids(options("series", ["project-a", "series-b", "performer-b"])),
    ["project-a", "series-b"],
    "交集为空时，已选的项仍然列出，可以取消",
  );
  assert.deepEqual(ids(options("performers", ["project-a"])), ["performer-a"]);
  assert.deepEqual(ids(options("uploaders", ["on"])), ["uploader-1"]);
  const onVocal = options("attributes", ["on"], "练习曲");
  assert.deepEqual(
    onVocal.map((option) => option.id),
    options("attributes", []).map((option) => option.id),
  );
  assert.deepEqual(
    onVocal.map(({ id, songs, resources }) => [id, songs, resources]),
    [
      ["off", 0, 0],
      ["on", 1, 1],
      ["pending-review", 0, 0],
    ],
  );
  assert.deepEqual(
    options("uploaders", ["uploader-1", "off"]).map(
      ({ id, songs, resources }) => [id, songs, resources],
    ),
    [
      ["uploader-1", 2, 2],
      ["uploader-2", 1, 0],
    ],
  );
});

test("搜索匹配歌曲及资源标题，键入全角词仍能找到同一资源", () => {
  const [match, ...others] = searchCatalog(catalog, "星图　ＯＦＦ", []);
  assert.ok(match);
  assert.equal(match.song.id, "sa");
  assert.deepEqual(
    match.resources.map((item) => item.id),
    ["a1"],
  );
  assert.deepEqual(others, []);
  assert.deepEqual(
    searchCatalog(catalog, "星图", []).map((row) => row.song.id),
    ["sa", "sb"],
  );
});

test("关键词参与搜索：歌曲关键词找到整首歌，资源关键词只找到那条资源", () => {
  const keyed = indexCatalog({
    version: "1",
    tags: [],
    songs: [
      { ...song("s1", "星图", "歌手 A", []), keywords: ["某部 gal"] },
      song("s2", "练习曲", "歌手 B", []),
    ],
    videos: [
      video("v1", "s1", "星图 伴奏", []),
      { ...video("v2", "s2", "练习曲 伴奏", []), keywords: ["LIVE"] },
      video("v3", "s2", "练习曲 另一版", []),
    ],
    uploaders: [],
  });
  assert.deepEqual(
    searchCatalog(keyed, "gal", []).map((row) => row.song.id),
    ["s1"],
  );
  const [live, ...rest] = searchCatalog(keyed, "live", []);
  assert.equal(live?.song.id, "s2");
  assert.deepEqual(
    live.resources.map((item) => item.id),
    ["v2"],
  );
  assert.deepEqual(rest, []);
});

test("筛选计数让资源继承歌曲标签，不把不可用资源计入可用资源数，并支持标签别名", () => {
  const results = searchCatalog(catalog, "", ["off"]);
  const counts = countCatalogTags(catalog, results, true);
  assert.deepEqual(
    [counts.songs.get("off"), counts.resources.get("off")],
    [2, 2],
  );
  assert.deepEqual(
    [counts.songs.get("uploader-2"), counts.resources.get("uploader-2")],
    [1, undefined],
  );
  assert.deepEqual(
    makeFilterGroups(
      catalog.tags,
      new Set(),
      "ＡＬＩＡＳ　Ａ",
      "performers",
      counts,
    ).flatMap((group) => group.labels),
    [{ id: "performer-a", name: "歌手 A", songs: 1, resources: 1 }],
  );
});

test("站点公开配置只允许隔离模式或同源 ECS API", () => {
  assert.deepEqual(parseRuntimeConfig({ mode: "isolated", apiBase: "/api" }), {
    mode: "isolated",
    apiBase: "/api",
  });
  assert.deepEqual(parseRuntimeConfig({ mode: "ecs", apiBase: "/api" }), {
    mode: "ecs",
    apiBase: "/api",
  });
  assert.throws(() =>
    parseRuntimeConfig({ mode: "ecs", apiBase: "https://example.invalid/api" }),
  );
});

test("移动端点开 B 站分 P 保持分 P 编号与浏览器回退", () => {
  const url = "https://www.bilibili.com/video/BV1111111111/?p=3";
  const android = bilibiliPlaybackTarget(
    url,
    "Mozilla/5.0 Android Chrome/130.0 Mobile",
    1,
  );
  assert.ok(android?.intent);
  assert.match(android.app, /^intent:\/\/video\/BV1111111111\?page=2/);
  assert.equal(android.web, url);
  assert.equal(
    bilibiliPlaybackTarget(url, "iPhone Safari", 5)?.app,
    "bilibili://video/BV1111111111?page=2",
  );
  assert.equal(
    bilibiliPlaybackTarget(url, "Windows Chrome/130.0", 0),
    undefined,
  );
});

test("UP 主筛选项按资源的 UP 主编号生成，名字取 UP 主表，没有记录时显示编号", () => {
  const reading = catalogForReading({
    version: "1",
    tags: [],
    uploaders: [{ mid: 7, name: "字幕组", updatedAt: "" }],
    songs: [song("s", "星图", "歌手 A", [])],
    videos: [
      { ...video("a", "s", "星图 KTV", []), uploaderMid: 7 },
      { ...video("b", "s", "星图 伴奏", []), uploaderMid: 8 },
    ],
  });
  const tags = new Map(reading.tags.map((tag) => [tag.id, tag]));
  assert.equal(tags.get("uploader-7")?.name, "字幕组");
  assert.equal(tags.get("uploader-8")?.name, "UID 8");
  assert.ok(
    reading.videos.every((item) =>
      item.tagIds.includes("uploader-" + item.uploaderMid),
    ),
  );
});

test("按审核状态筛选：只看已审核时未审核的资源不出现，没挂歌的资源也能按标题搜到", () => {
  const index = indexCatalog(
    catalogForReading({
      version: "1",
      tags: [],
      uploaders: [],
      songs: [song("s", "星图", "歌手 A", [])],
      videos: [
        video("ok", "s", "星图 KTV", []),
        { ...video("new", "s", "星图 新收录", []), status: "unreviewed" },
        { ...video("loose", null, "无名曲 卡拉OK", []), status: "unreviewed" },
      ],
    }),
  );
  const ids = (query, selected) =>
    searchCatalog(index, query, selected).flatMap(({ resources }) =>
      resources.map((resource) => resource.id),
    );
  assert.deepEqual(ids("", ["review-reviewed"]), ["ok"]);
  assert.deepEqual(ids("", ["review-unreviewed"]), ["new", "loose"]);
  assert.deepEqual(
    searchCatalog(index, "无名曲", []).map(({ song }) => [
      song.id,
      song.unattached,
    ]),
    [["loose", true]],
  );
});

test("人声按 vocal 字段生成筛选项：选 On Vocal 只剩人声是 on 的资源", () => {
  const index = indexCatalog(
    catalogForReading({
      version: "1",
      tags: [],
      uploaders: [],
      songs: [song("s", "星图", "歌手 A", [])],
      videos: [
        { ...video("on", "s", "星图 原唱", []), vocal: "on" },
        { ...video("off", "s", "星图 伴奏", []), vocal: "off" },
        video("unknown", "s", "星图 KTV", []),
      ],
    }),
  );
  const ids = (selected) =>
    searchCatalog(index, "", selected).flatMap(({ resources }) =>
      resources.map((resource) => resource.id),
    );
  assert.deepEqual(ids(["on"]), ["on"]);
  assert.deepEqual(ids(["vocal-unmarked"]), ["unknown"]);
  assert.deepEqual(ids(["on", "off"]).sort(), ["off", "on"]);
});

test("审核页每条资源只在一个分类里，未关联歌曲的资源给出同名歌曲作为候选，被排除的歌不当候选", () => {
  const snapshot = {
    version: "1",
    tags: [],
    songs: [
      song("s1", "Palette", "島村卯月", []),
      song("s2", "星图", "歌手 A", []),
      { ...song("s3", "Palette", "重复导入", []), status: "excluded" },
    ],
    videos: [
      { ...video("a", "s2", "星图 KTV", []), status: "reviewed" },
      {
        ...video("b", null, "【ニコカラ】Palette – CINDERELLA GIRLS", []),
        status: "unreviewed",
      },
      { ...video("c", "s2", "星图 报错的", []), status: "unreviewed" },
      { ...video("d", null, "广告", []), status: "rejected" },
    ],
  };
  const reports = [{ id: "1", videoId: "c", kind: "wrong_vocal", note: "" }];
  const ids = (tab) =>
    reviewQueue(snapshot, reports, tab).map((item) => item.video.id);
  assert.deepEqual(ids("unreviewed"), ["b"], "被报错的只出现在被报错里");
  assert.deepEqual(ids("reported"), ["c"]);
  assert.deepEqual(ids("rejected"), ["d"]);
  assert.deepEqual(
    excludedSongs(snapshot).map((song) => song.id),
    ["s3"],
    "被排除的歌另外列出",
  );
  const [loose] = reviewQueue(snapshot, reports, "unreviewed");
  assert.deepEqual(
    loose.candidates.map((song) => song.id),
    ["s1"],
  );
  assert.deepEqual(reviewCounts(snapshot, reports), {
    pending: 0,
    unreviewed: 1,
    reported: 1,
    rejected: 2,
  });
});

test("规则预审：待审核按完整程度排序，缺得多的在前并写明原因；待确认写明为什么不像卡拉 OK", () => {
  const snapshot = {
    version: "1",
    tags: [],
    songs: [song("s1", "星图", "歌手 A", [])],
    videos: [
      {
        ...video("fine", "s1", "星图 KTV", []),
        vocal: "off",
        status: "unreviewed",
        durationSec: 240,
      },
      {
        ...video("loose", null, "星图 KTV", []),
        vocal: "unknown",
        status: "unreviewed",
        durationSec: 240,
      },
      {
        ...video("long", "s1", "星图 KTV", []),
        vocal: "on",
        status: "unreviewed",
        durationSec: 3600,
      },
      {
        ...video("amv", "s1", "【AMV】星图", []),
        vocal: "on",
        status: "pending",
        durationSec: 240,
      },
      {
        ...video("tagged", "s1", "星图", []),
        vocal: "on",
        status: "pending",
        sourceTags: ["卡拉OK"],
        durationSec: 5,
      },
    ],
  };
  const queue = (tab) =>
    reviewQueue(snapshot, [], tab).map((item) => [item.video.id, item.reasons]);
  // 缺得多（未关联 + 人声）的排在只是时长异常的前面，什么都不缺的在最后
  assert.deepEqual(queue("unreviewed"), [
    ["loose", ["unlinked", "vocal"]],
    ["long", ["duration"]],
    ["fine", []],
  ]);
  assert.deepEqual(queue("pending"), [
    ["tagged", ["duration"]],
    ["amv", ["no-keyword"]],
  ]);
  assert.equal(reviewCounts(snapshot, []).pending, 2);
});
