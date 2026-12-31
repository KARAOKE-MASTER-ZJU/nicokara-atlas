import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, shallowRef } from "vue";
import { matchesSongTitle } from "@atlas/shared/rules/search-rules";
import {
  formatSearchFilter,
  parseSearchQuery,
} from "../src/domain/catalog/query.ts";
import {
  catalogChoices,
  suggestSearch,
} from "../src/domain/catalog/suggestions.ts";
import { indexCatalog } from "../src/domain/catalog/index.ts";
import {
  catalogForReading,
  parseCatalog,
} from "../src/domain/catalog/snapshot.ts";
import {
  candidateLookup,
  excludedSongs,
  reviewBadgeTotal,
  reviewCounts,
  reviewQueue,
} from "../src/domain/review/queue.ts";
import { countFacets, searchCatalog } from "../src/domain/catalog/search.ts";
import {
  countFilterOptions,
  makeFilterGroups,
  subscribedUploaderFacets,
} from "../src/domain/catalog/facets.ts";
import {
  ancestorsOf,
  categoryTree,
  withAncestors,
} from "../src/domain/catalog/categories.ts";
import { songCredits } from "../src/domain/catalog/credits.ts";
import { useCatalogBrowse } from "../src/features/catalog/use-catalog-browse.ts";
import { useCatalogSelection } from "../src/features/catalog/use-catalog-selection.ts";
import { searchMoveTargets } from "../src/domain/library/move-resource.ts";
import { bilibiliPlaybackTarget } from "../src/domain/catalog/playback.ts";
import { resourceDisplayTitle } from "../src/domain/catalog/resources.ts";
import { ktvSongTitle } from "../src/domain/ktv/requests.ts";

const category = (id, name, parentId = null, position = 0, aliases = []) => ({
  id,
  name,
  parentId,
  position,
  aliases,
  updatedAt: "",
});
const song = (id, title, artists, categoryIds) => ({
  id,
  title,
  artists,
  categoryIds,
  aliases: [],
  keywords: [],
  groupId: null,
  note: "",
  status: "active",
  updatedAt: "",
});
const video = (id, songId, title, fields = {}) => ({
  id,
  songId,
  title,
  partTitle: "",
  vocal: "unknown",
  uploaderMid: null,
  available: true,
  status: "reviewed",
  priority: 0,
  sourceTags: [],
  keywords: [],
  url: "",
  ...fields,
});
const c = (id) => "category:" + id;
// 企划 A › 组合 A；组合 B 在顶层。sd 只挂了下级（上级被手动去掉了）
const catalog = indexCatalog({
  version: "1",
  categories: [
    category("series-b", "组合 B"),
    category("series-a", "组合 A", "project-a", 0, ["Alias A"]),
    category("project-a", "企划 A", null, 0),
  ],
  songs: [
    song("sa", "星图", ["歌手 A"], ["project-a", "series-a"]),
    song("sb", "星图续曲", ["歌手 B"], ["series-b"]),
    song("sc", "练习曲", ["歌手 A"], ["project-a", "series-a"]),
    song("sd", "间奏曲", ["歌手 B"], ["series-a"]),
  ],
  videos: [
    video("a1", "sa", "星图伴奏 Off Vocal", { vocal: "off", uploaderMid: 1 }),
    video("a2", "sa", "星图备用资源", {
      vocal: "off",
      uploaderMid: 2,
      available: false,
    }),
    video("a3", "sa", "星图人声版", {
      vocal: "on",
      uploaderMid: 1,
      status: "unreviewed",
    }),
    video("b1", "sb", "星图续曲伴奏", { vocal: "off", uploaderMid: 1 }),
    video("c1", "sc", "练习曲示范", { vocal: "on", uploaderMid: 1 }),
    video("d1", "sd", "间奏曲伴奏", { vocal: "off", uploaderMid: 1 }),
  ],
  uploaders: [
    { mid: 1, name: "上传者一", updatedAt: "" },
    { mid: 2, name: "上传者二", updatedAt: "" },
  ],
});
const results = (...ids) => searchCatalog(catalog, "", ids);
const songs = (...ids) => results(...ids).map(({ song }) => song.id);
const videos = (...ids) =>
  results(...ids).flatMap(({ resources }) =>
    resources.map((resource) => resource.id),
  );

test("分类取交集；人声、审核状态、UP 主组内取并集、组间取交集，资源按资源层面的组筛", () => {
  // 每个分类各成一组：用来找同时属于几个企划的歌（如点歌合战）
  assert.deepEqual(songs(c("project-a"), c("series-a")), ["sa", "sc"]);
  assert.deepEqual(songs(c("project-a"), c("series-b")), []);
  assert.deepEqual(
    songs(c("project-a")),
    ["sa", "sc"],
    "选上级不展开到下级：只挂了下级的 sd 不出现",
  );
  assert.deepEqual(videos("vocal:on", "vocal:off", "status:unreviewed"), [
    "a3",
  ]);
  assert.deepEqual(videos("uploader:1", "uploader:2", "vocal:off"), [
    "a1",
    "a2",
    "b1",
    "d1",
  ]);
  assert.deepEqual(videos("uploader:2", "vocal:on"), []);
  assert.deepEqual(
    songs(c("series-a"), "vocal:on"),
    ["sa", "sc"],
    "分类看歌曲，人声看资源",
  );
});

test("已失效按资源筛，与无可用资源同时选择时只列出资源全部失效的歌", () => {
  const index = indexCatalog({
    version: "1",
    categories: [],
    uploaders: [],
    songs: [
      song("empty", "没有资源", [], []),
      song("expired", "全部失效", [], []),
      song("mixed", "部分失效", [], []),
    ],
    videos: [
      video("a1", "expired", "失效伴奏一", { available: false }),
      video("a2", "expired", "失效伴奏二", { available: false }),
      video("b1", "mixed", "失效伴奏三", { available: false }),
      video("b2", "mixed", "可用伴奏"),
    ],
  });
  const groups = makeFilterGroups(
    index.facets,
    index.tree,
    new Set(),
    "",
    "attributes",
    countFacets(index, searchCatalog(index, "", [])),
  );
  const [coverage, links] = groups.slice(-2);
  assert.deepEqual([coverage.name, links.name], ["曲目资源", "链接状态"]);
  const noUsable = coverage.labels.find((item) => item.name === "无可用资源");
  const [expired] = links.labels;
  assert.deepEqual(
    [expired.name, expired.songs, expired.resources],
    ["已失效", 2, 3],
  );
  const rows = (...selected) =>
    searchCatalog(index, "", selected).map(({ song, resources }) => [
      song.id,
      resources.map((resource) => resource.id),
    ]);
  assert.deepEqual(rows(expired.id), [
    ["expired", ["a1", "a2"]],
    ["mixed", ["b1"]],
  ]);
  assert.deepEqual(rows(noUsable.id, expired.id), [["expired", ["a1", "a2"]]]);
});

test("不认识的筛选项（旧版本留下的标签 id、已删除的分类）直接忽略", () => {
  const all = songs();
  assert.deepEqual(songs("off", "uploader-1", "review-reviewed"), all);
  assert.deepEqual(songs(c("deleted"), "vocal:maybe"), all);
  assert.deepEqual(songs("series-a", c("series-b")), ["sb"]);
});

test("排除：带任意一个被排除项的歌和资源都去掉，再和选中的组合", () => {
  const rows = (selected, excluded, query = "") =>
    searchCatalog(catalog, query, selected, excluded).map(
      ({ song, resources }) => [song.id, resources.map(({ id }) => id)],
    );
  assert.deepEqual(
    rows([], [c("project-a")]).map(([id]) => id),
    ["sb", "sd"],
    "排除上级分类，挂着它的下级的歌一起去掉",
  );
  assert.deepEqual(rows([], [c("project-a"), c("series-b")]), [["sd", ["d1"]]]);
  assert.deepEqual(rows([c("series-a")], [c("project-a")]), [["sd", ["d1"]]]);
  assert.deepEqual(
    rows([], ["vocal:off"]),
    [
      ["sa", ["a3"]],
      ["sc", ["c1"]],
    ],
    "只去掉带这一项的资源；资源一个不剩的歌不列出",
  );
  assert.deepEqual(rows([c("series-a"), "vocal:off"], ["uploader:2"]), [
    ["sa", ["a1"]],
    ["sd", ["d1"]],
  ]);
  assert.deepEqual(rows([], ["vocal:on", "uploader:1"]), [["sa", ["a2"]]]);
  assert.deepEqual(
    rows([], ["uploader:2"], "备用资源"),
    [],
    "被排除的资源不再让歌命中搜索词",
  );
  assert.deepEqual(rows([], [c("deleted")]), rows([], []));
});

// 一首有资源，一首的资源全部失效，一首本来就没有资源
const sparse = indexCatalog({
  version: "1",
  categories: [],
  uploaders: [],
  songs: [
    song("full", "有资源", [], []),
    song("expired", "全部失效", [], []),
    song("empty", "没有资源", [], []),
  ],
  videos: [
    video("f1", "full", "伴奏", { vocal: "off" }),
    video("x1", "expired", "失效伴奏", { vocal: "off", available: false }),
  ],
});

test("排除资源层面的项不影响本来就没有资源的歌；排除「无可用资源」去掉没有可用资源的歌", () => {
  const listed = (...excluded) =>
    searchCatalog(sparse, "", [], excluded).map(({ song }) => song.id);
  assert.deepEqual(listed("vocal:off"), ["empty"]);
  assert.deepEqual(listed("unavailable"), ["full", "empty"]);
  assert.deepEqual(listed("unrecorded"), ["full"]);
});

const count = (ids, query = "", excluded = []) =>
  countFacets(catalog, searchCatalog(catalog, query, ids, excluded));
const baseline = count([]);
function options(
  dimension,
  ids,
  { query = "", filter = "", excluded = [] } = {},
) {
  const countsForFacet = countFilterOptions(
    catalog.facets,
    ids,
    excluded,
    count(ids, query, excluded),
    (selected, without) => count(selected, query, without),
  );
  return makeFilterGroups(
    catalog.facets,
    catalog.tree,
    new Set([...ids, ...excluded]),
    filter,
    dimension,
    baseline,
    { countsForFacet },
  ).flatMap((group) => group.labels);
}
const ids = (labels) => labels.map((label) => label.id);
const numbers = (labels) =>
  labels.map(({ id, songs, resources }) => [id, songs, resources]);

test("分类按树列出：下级缩进在上级下，同级按排序再按名字，上级总随下级列出", () => {
  assert.deepEqual(
    options("categories", []).map(({ id, depth, parent, hasChildren }) => [
      id,
      depth,
      parent,
      hasChildren,
    ]),
    [
      [c("project-a"), 0, null, true],
      [c("series-a"), 1, c("project-a"), false],
      [c("series-b"), 0, null, false],
    ],
  );
  assert.deepEqual(
    numbers(options("categories", [c("project-a")])).map(([id, songs]) => [
      id,
      songs,
    ]),
    [
      [c("project-a"), 2],
      [c("series-a"), 2],
      [c("series-b"), 0],
    ],
    "已选「企划 A」时，和它没有共同歌曲的「组合 B」留在原位显示 0，列表不跳动",
  );
  assert.deepEqual(
    ids(options("categories", [c("project-a"), c("series-b")])),
    [c("project-a"), c("series-a"), c("series-b")],
    "交集为空时，已选的项和其他项都仍然列出，可以取消",
  );
  assert.deepEqual(
    ids(options("categories", [], { filter: "组合 A" })),
    [c("project-a"), c("series-a")],
    "搜到下级时带出上级",
  );
});

test("每项的数字去掉它自己所在的组来算；零结果行保留", () => {
  assert.deepEqual(
    numbers(options("uploaders", ["vocal:on"])).map(([id, songs]) => [
      id,
      songs,
    ]),
    [
      ["uploader:1", 2],
      ["uploader:2", 0],
    ],
    "其他维度也保留零结果行",
  );
  assert.deepEqual(
    numbers(options("attributes", ["vocal:on"], { query: "练习曲" })),
    [
      ["vocal:on", 1, 1],
      ["vocal:off", 0, 0],
      ["status:reviewed", 1, 1],
      ["status:unreviewed", 0, 0],
      ["unavailable", 0, 0],
    ],
  );
  assert.deepEqual(numbers(options("uploaders", ["uploader:1", "vocal:off"])), [
    ["uploader:1", 3, 3],
    ["uploader:2", 1, 0],
  ]);
});

test("被排除项的数字是它自己排掉了多少，其余项按当前结果计", () => {
  const songCounts = (...args) =>
    Object.fromEntries(options(...args).map(({ id, songs }) => [id, songs]));
  assert.deepEqual(
    songCounts("categories", [], { excluded: [c("project-a"), c("series-b")] }),
    { [c("project-a")]: 2, [c("series-a")]: 1, [c("series-b")]: 1 },
  );
  const attributes = songCounts("attributes", ["vocal:on"], {
    excluded: ["status:unreviewed"],
  });
  assert.equal(attributes["status:unreviewed"], 1, "选中的照常算");
  assert.equal(attributes["status:reviewed"], 1);
  assert.equal(attributes["vocal:on"], 1);
  assert.equal(attributes["vocal:off"], 3, "选中的那一组仍然去掉自己来算");
});

/** 曲库页的筛选状态；index 可以换成另一份曲库 */
function browsing(t, initial = catalog) {
  const index = shallowRef(initial);
  const scope = effectScope();
  t.after(() => scope.stop());
  const browse = scope.run(() =>
    useCatalogBrowse(
      (rows) => rows,
      () => index.value,
      () => false,
    ),
  );
  return {
    index,
    browse,
    state: () => [[...browse.selected.value], [...browse.excluded.value]],
    listed: () => browse.results.value.map(({ song }) => song.id),
  };
}

test("筛选项在不筛、只看、排除之间切换，同一项不会两边都有", (t) => {
  const { browse, state, listed } = browsing(t);
  browse.excludeFilter(c("project-a"), true);
  browse.chooseFilter(c("series-a"), true);
  browse.excludeFilter("uploader:2", true);
  assert.deepEqual(state(), [[c("series-a")], [c("project-a"), "uploader:2"]]);
  assert.deepEqual(listed(), ["sd"]);
  assert.deepEqual(browse.chips.value, [
    { id: c("series-a"), name: "组合 A", excluded: false },
    { id: c("project-a"), name: "企划 A", excluded: true },
    { id: "uploader:2", name: "上传者二", excluded: true },
  ]);
  assert.deepEqual(
    [...browse.dimensionCounts.value],
    [
      ["categories", 2],
      ["uploaders", 1],
    ],
  );

  browse.chooseFilter(c("project-a"), true);
  browse.excludeFilter(c("series-a"), true);
  assert.deepEqual(state(), [[c("project-a")], ["uploader:2", c("series-a")]]);
  browse.excludeFilter(c("series-a"), false);
  assert.deepEqual(state(), [[c("project-a")], ["uploader:2"]]);
  browse.clearFilters();
  assert.deepEqual(state(), [[], []]);
  assert.deepEqual(listed(), ["sa", "sb", "sc", "sd"]);
});

test("被排除的项在曲库里没有歌也列在面板里；换曲库后不认识的排除项去掉", async (t) => {
  const { browse, index, state } = browsing(t);
  browse.chooseDimension("attributes");
  const rows = () =>
    browse.currentGroups.value.flatMap((group) => ids(group.labels));
  assert.ok(!rows().includes("status:pending"));
  browse.excludeFilter("status:pending", true);
  assert.ok(rows().includes("status:pending"));
  browse.excludeFilter(c("series-b"), true);
  index.value = sparse;
  await nextTick();
  assert.deepEqual(state(), [[], ["status:pending"]]);
});

test("合并分类后排除项换成合并目标；目标已经选中或排除时保持目标的状态", (t) => {
  const { browse, state } = browsing(t);
  const [source, target] = [c("series-a"), c("series-b")];
  browse.excludeFilter(source, true);
  browse.replaceFilter(source, target);
  assert.deepEqual(state(), [[], [target]]);

  browse.chooseFilter(source, true);
  browse.replaceFilter(source, target);
  assert.deepEqual(state(), [[], [target]], "目标原来是排除");

  browse.chooseFilter(target, true);
  browse.excludeFilter(source, true);
  browse.replaceFilter(source, target);
  assert.deepEqual(state(), [[target], []], "目标原来是选中");
});

test("默认隐藏没有资源的歌：排除「无可用资源」后不再提示还有没显示的", (t) => {
  const { browse, listed } = browsing(t, sparse);
  assert.deepEqual(listed(), ["expired", "full"]);
  assert.equal(browse.hiddenEmpty.value, 1);
  browse.excludeFilter("unrecorded", true);
  assert.deepEqual(listed(), ["full"]);
  assert.equal(browse.hiddenEmpty.value, 0);
});

test("没有搜索词时按曲名排，写法不同的同名歌相邻并保持入库先后，未挂歌的排在最后；有搜索词时仍按命中程度", () => {
  const index = indexCatalog(
    catalogForReading({
      version: "1",
      categories: [category("live", "演唱会")],
      uploaders: [],
      songs: [
        song("umi", "うみ", ["歌手"], ["live"]),
        song("blue-1", "Blue", [], []),
        song("ame-1", "アメ", ["歌手"], ["live"]),
        song("blue-2", "ＢＬＵＥ", [], ["live"]),
        song("ame-2", "あめ", [], []),
      ],
      videos: [video("card-b", null, "blue"), video("card-a", null, "ＡＭＥ")],
    }),
  );
  const order = (query, ...selected) =>
    searchCatalog(index, query, selected).map(({ song }) => song.id);
  assert.deepEqual(order(""), [
    "blue-1",
    "blue-2",
    "ame-1",
    "ame-2",
    "umi",
    "card-a",
    "card-b",
  ]);
  assert.deepEqual(order("", c("live")), ["blue-2", "ame-1", "umi"]);
  assert.deepEqual(order("cat:演唱会"), ["blue-2", "ame-1", "umi"]);
  assert.deepEqual(order("歌手"), ["umi", "ame-1"], "同分的不改按曲名排");
});

test("编辑时勾歌、取消勾歌都不动它的资源，没挂歌的卡片连同资源一起勾；平时取消勾歌连同资源一起取消", (t) => {
  const results = shallowRef(
    searchCatalog(
      indexCatalog(
        catalogForReading({
          version: "1",
          categories: [],
          uploaders: [],
          songs: [song("s", "歌", [], [])],
          videos: [
            video("v1", "s", "甲"),
            video("v2", "s", "乙"),
            video("card", null, "丙"),
          ],
        }),
      ),
      "",
      [],
    ),
  );
  const editing = shallowRef(true);
  const scope = effectScope();
  t.after(() => scope.stop());
  const selection = scope.run(() =>
    useCatalogSelection(results, shallowRef(true), () => editing.value),
  );
  const picked = () => [...selection.picks.value.keys()].sort();
  const tick = (kind, id, checked = true) =>
    selection.pick({ kind, id }, checked);

  tick("track", "s");
  assert.deepEqual(picked(), ["track:s"]);
  tick("video", "v1");
  tick("track", "s", false);
  assert.deepEqual(picked(), ["video:v1"]);
  tick("track", "card");
  assert.deepEqual(picked(), ["track:card", "video:card", "video:v1"]);
  tick("track", "card", false);
  assert.deepEqual(picked(), ["video:v1"]);
  selection.clear();
  selection.pickTracks(results.value);
  assert.deepEqual(picked(), ["track:card", "track:s", "video:card"]);

  selection.clear();
  editing.value = false;
  tick("track", "s");
  assert.deepEqual(picked(), ["track:s"]);
  tick("video", "v1");
  tick("track", "s", false);
  assert.deepEqual(picked(), []);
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

test("判断哪些订阅算已订阅 UP 主：UP 主、合集、列表、分 P 及暂停的都算，收藏夹和无归属的不算", () => {
  const subscribed = subscribedUploaderFacets([
    { kind: "uploader", ownerMid: 101 },
    { kind: "season", ownerMid: 102 },
    { kind: "series", ownerMid: 103 },
    { kind: "video", ownerMid: 104 },
    { kind: "uploader", ownerMid: 105, enabled: false },
    { kind: "favorite", ownerMid: 201 },
    { kind: "favorite", ownerMid: null },
    { kind: "video", ownerMid: null },
  ]);
  assert.deepEqual([...subscribed].sort(), [
    "uploader:101",
    "uploader:102",
    "uploader:103",
    "uploader:104",
    "uploader:105",
  ]);
});

test("关键词参与搜索：歌曲关键词找到整首歌，资源关键词只找到那条资源", () => {
  const keyed = indexCatalog({
    version: "1",
    categories: [],
    songs: [
      { ...song("s1", "星图", ["歌手 A"], []), keywords: ["某部 gal"] },
      song("s2", "练习曲", ["歌手 B"], []),
    ],
    videos: [
      video("v1", "s1", "星图 伴奏"),
      { ...video("v2", "s2", "练习曲 伴奏"), keywords: ["LIVE"] },
      video("v3", "s2", "练习曲 另一版"),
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

test("搜 Palette 和偶像大师时，曲名与分类同时命中的歌排在视频标题命中的前面", () => {
  const index = indexCatalog(
    catalogForReading({
      version: "1",
      categories: [
        category("imas", "偶像大师", null, 0, ["アイマス"]),
        category("cg", "灰姑娘女孩", "imas"),
      ],
      songs: [
        song("compilation", "选集", [], []),
        song("split", "其他版本", [], []),
        song("channel", "Palette", [], []),
        { ...song("singer", "现场", ["Palette"], []), keywords: ["偶像大师"] },
        song("palette", "Palette", [], ["imas", "cg"]),
      ],
      videos: [
        video("mention", "compilation", "Palette 偶像大师"),
        video("other", "compilation", "其他歌曲"),
        video("first", "split", "Palette"),
        video("second", "split", "偶像大师"),
        video("uploaded", "channel", "伴奏", { uploaderMid: 9 }),
        video("off", "palette", "伴奏"),
        video("on", "palette", "原唱"),
        video("loose", null, "Palette 偶像大师"),
      ],
      uploaders: [{ mid: 9, name: "偶像大师字幕组", updatedAt: "" }],
    }),
  );
  assert.deepEqual(
    searchCatalog(index, "Palette 偶像大师", []).map(({ song, resources }) => [
      song.id,
      resources.map((resource) => resource.id),
    ]),
    [
      ["palette", ["off", "on"]],
      ["singer", []],
      ["channel", ["uploaded"]],
      ["loose", ["loose"]],
      ["compilation", ["mention"]],
    ],
  );
  assert.deepEqual(
    searchCatalog(index, "Palette アイマス", []).map(({ song }) => song.id),
    ["palette"],
  );
});

test("只识别半角英文前缀，只有带前缀的条件可以排除", () => {
  const input =
    'UP:"One Two" -CaT:Live -ARTIST:Li -Aria- up：X ＵＰ:Y 歌手:明 vocal:off "two words"';
  assert.deepEqual(
    parseSearchQuery(input).map(({ field, excluded, value }) => [
      field,
      excluded,
      value,
    ]),
    [
      ["up", false, "One Two"],
      ["cat", true, "Live"],
      ["artist", true, "Li"],
      [null, false, "-Aria-"],
      [null, false, "up：X"],
      [null, false, "ＵＰ:Y"],
      [null, false, "歌手:明"],
      [null, false, "vocal:off"],
      [null, false, "two words"],
    ],
  );
});

test("分类、演唱者、UP 主条件逐个求交，排除 UP 主只移走他的资源", () => {
  const rows = (query, selected = []) =>
    searchCatalog(catalog, query, selected).map(({ song, resources }) => [
      song.id,
      resources.map((item) => item.id),
    ]);
  assert.deepEqual(
    rows('星图 CAT:"Alias A" artist:"歌手 A" up:1 -up:上传者二', ["vocal:on"]),
    [["sa", ["a3"]]],
  );
  assert.deepEqual(rows('cat:"组合 A" -artist:"歌手 A"'), [["sd", ["d1"]]]);
  assert.deepEqual(rows('星图 -cat:"组合 B" -up:1'), [["sa", ["a2"]]]);
  assert.deepEqual(rows("up:上传者"), []);
  assert.deepEqual(rows("up:1 up:2"), []);
  assert.deepEqual(rows("cat:组合"), []);
  assert.deepEqual(rows("artist:手"), []);
  assert.deepEqual(
    rows('cat:"企划 A"').map(([id]) => id),
    ["sa", "sc"],
  );
  assert.deepEqual(rows("-星图"), rows("星图"));
});

test("带引号的普通词在单个字段内连续匹配，未识别的语法仍搜原文", () => {
  const name = 'Band "A" \\ Remix\tLive';
  assert.equal(
    parseSearchQuery(formatSearchFilter("cat", name, false))[0].value,
    name,
  );
  const index = indexCatalog({
    version: "1",
    categories: [],
    uploaders: [],
    videos: [],
    songs: [
      song("phrase", "Blue Sky 演出", [], []),
      song("split", "Blue", ["Sky"], []),
      song("gap", "Blue New Sky", [], []),
      { ...song("aliases", "演出", [], []), aliases: ["Blue", "Sky"] },
      song("literal", "-Aria- up:星 vocal:off 歌手:明", [], []),
    ],
  });
  const ids = (query) =>
    searchCatalog(index, query, []).map((row) => row.song.id);
  assert.deepEqual(ids('"BLUE SKY"'), ["phrase"]);
  assert.deepEqual(
    new Set(ids("blue sky")),
    new Set(["phrase", "split", "gap", "aliases"]),
  );
  for (const query of ["-Aria-", "up：星", "vocal:off", "歌手:明"])
    assert.deepEqual(ids(query), ["literal"]);
  assert.deepEqual(ids("up:星"), []);
});

test("候选保留分类原名和上级，同名 UP 主填入各自的编号", () => {
  const index = indexCatalog({
    ...catalog.snapshot,
    uploaders: [
      { mid: 1, name: "同名", updatedAt: "" },
      { mid: 2, name: "同名", updatedAt: "" },
    ],
  });
  const choices = catalogChoices(index);
  const find = (query) =>
    suggestSearch(choices, parseSearchQuery(query)[0]).flatMap(
      (group) => group.items,
    );
  const uploaders = find("-UP:同");
  assert.deepEqual(
    uploaders.map((item) => [item.syntax, item.detail]),
    [
      ["-up:1", "mid 1"],
      ["-up:2", "mid 2"],
    ],
  );
  assert.deepEqual(
    searchCatalog(index, uploaders[0].syntax, []).flatMap((row) =>
      row.resources.map((item) => item.id),
    ),
    ["a2"],
  );
  const [category] = find('cat:"alias a"');
  assert.equal(category.syntax, 'cat:"组合 A"');
  assert.equal(category.detail, "企划 A");
  assert.deepEqual(find("不存在"), []);
});

test("演唱者候选保留联合署名按包含给出，artist: 按完整署名精确筛选", () => {
  const index = indexCatalog({
    ...catalog.snapshot,
    songs: [song("sa", "合唱", ["Roselia、MyGO!!!!!", "嘉宾"], [])],
  });
  const choices = catalogChoices(index);
  const suggestions = suggestSearch(
    choices,
    parseSearchQuery("artist:MyGO")[0],
  );
  assert.deepEqual(
    suggestions.flatMap((group) =>
      group.items.map((item) => item.label.join("")),
    ),
    ["Roselia、MyGO!!!!!"],
  );
  const songs = (query) =>
    searchCatalog(index, query, []).map((row) => row.song.id);
  assert.deepEqual(songs('artist:"Roselia、MyGO!!!!!" artist:嘉宾'), ["sa"]);
  assert.deepEqual(songs("artist:Roselia"), []);
  assert.deepEqual(songs('artist:"MyGO!!!!! 嘉宾"'), []);
});

test("假名可以互搜，曲名和别名、演唱者、关键词、资源标题、来源依次排序", () => {
  const index = indexCatalog({
    version: "1",
    categories: [],
    uploaders: [],
    songs: [
      song("tag", "甲", [], []),
      song("part", "乙", [], []),
      song("keyword", "丙", [], []),
      song("artist", "丁", ["らぶ"], []),
      { ...song("alias", "戊", [], []), aliases: ["ﾗﾌﾞ"] },
      { ...song("title", "ラブ", [], []), aliases: ["キャットコール"] },
    ],
    videos: [
      video("tagged", "tag", "伴奏", { sourceTags: ["ラブ"] }),
      video("titled", "part", "伴奏", { partTitle: "ラブ" }),
      video("keyed", "keyword", "伴奏", { keywords: ["ラブ"] }),
    ],
  });
  const ids = (query) =>
    searchCatalog(index, query, []).map(({ song }) => song.id);
  for (const query of ["らぶ", "ﾗﾌﾞ"])
    assert.deepEqual(ids(query), [
      "title",
      "alias",
      "artist",
      "keyword",
      "part",
      "tag",
    ]);
  assert.deepEqual(ids("きゃっとこーる"), ["title"]);
  assert.deepEqual(ids("きやっとこーる"), []);
  assert.deepEqual(ids("きゃっとこる"), []);
});

test("筛选计数让可用资源继承歌曲的分类，分类别名可搜", () => {
  const counts = countFacets(catalog, results("vocal:off"));
  assert.deepEqual(
    [counts.songs.get("vocal:off"), counts.resources.get("vocal:off")],
    [3, 3],
  );
  assert.deepEqual(
    [counts.songs.get("uploader:2"), counts.resources.get("uploader:2")],
    [1, undefined],
  );
  assert.deepEqual(
    [counts.songs.get(c("series-a")), counts.resources.get(c("series-a"))],
    [2, 2],
  );
  assert.deepEqual(
    makeFilterGroups(
      catalog.facets,
      catalog.tree,
      new Set(),
      "ＡＬＩＡＳ　Ａ",
      "categories",
      counts,
    ).flatMap((group) => group.labels),
    [
      {
        id: c("project-a"),
        name: "企划 A",
        songs: 1,
        resources: 1,
        depth: 0,
        parent: null,
        hasChildren: true,
      },
      {
        id: c("series-a"),
        name: "组合 A",
        songs: 2,
        resources: 2,
        depth: 1,
        parent: c("project-a"),
        hasChildren: false,
      },
    ],
  );
});

test("分类树：同级按 position、相同时按 id，缺失的上级和成环的分类当作顶层", () => {
  const tree = categoryTree([
    category("z", "Z 子", "a", 1),
    category("c", "丙", null, 2),
    category("b", "乙", null, 2),
    category("a", "甲", null, 1),
    category("first", "最前", null, 0),
    category("y", "Y 子", "a", 0),
    category("lost", "孤儿", "missing", 9),
    category("loop1", "环一", "loop2", 9),
    category("loop2", "环二", "loop1", 9),
    category("under", "环下", "loop1", 9),
  ]);
  const ids = tree.map((node) => [node.category.id, node.depth]);
  assert.deepEqual(ids.slice(0, 6), [
    ["first", 0],
    ["a", 0],
    ["y", 1],
    ["z", 1],
    ["b", 0],
    ["c", 0],
  ]);
  assert.equal(tree.length, 10, "每个分类恰好出现一次");
  const depth = new Map(ids);
  assert.equal(depth.get("lost"), 0);
  assert.equal(depth.get("loop1"), 0);
  assert.equal(depth.get("loop2"), 0);
  assert.equal(depth.get("under"), 1);
  const map = new Map(
    [
      category("p", "上"),
      category("q", "中", "p"),
      category("r", "下", "q"),
    ].map((item) => [item.id, item]),
  );
  assert.deepEqual(ancestorsOf("r", map), ["q", "p"]);
  assert.deepEqual(withAncestors(["x"], "r", map), ["x", "p", "q", "r"]);
  assert.deepEqual(withAncestors(["q"], "r", map), ["q", "p", "r"]);
  assert.deepEqual(withAncestors(["x"], "missing", map), ["x"]);
});

test("歌曲副标题只列最下层的分类", () => {
  assert.equal(
    songCredits(catalog.songs.get("sa"), catalog.categories).short,
    "歌手 A · 组合 A",
  );
  const duet = songCredits(
    song(
      "s_duet",
      "合唱",
      ["Poppin'Party", "ハロー、ハッピーワールド！", "Roselia"],
      ["series-a"],
    ),
    catalog.categories,
  );
  assert.equal(
    duet.short,
    "Poppin'Party / ハロー、ハッピーワールド！ / Roselia · 组合 A",
  );
  const crowd = songCredits(
    song("s_crowd", "全员", ["甲", "乙", "丙", "丁"], ["series-a"]),
    catalog.categories,
  );
  assert.equal(crowd.short, "甲 / 乙 / 丙 等 · 组合 A");
  assert.equal(crowd.full, "甲 / 乙 / 丙 / 丁 · 组合 A");
  const targets = searchMoveTargets(
    {
      songs: [
        song("s1", "キズナミュージック♪", ["Poppin'Party", "Roselia"], []),
      ],
    },
    null,
    "キズナ",
  );
  assert.deepEqual(targets, [
    { id: "s1", label: "キズナミュージック♪ – Poppin'Party / Roselia" },
  ]);
});

test("读曲库时补齐分类缺的字段，「无可用资源」只筛歌曲，未挂歌的资源卡片不算", () => {
  const snapshot = parseCatalog({
    version: "1",
    categories: [{ id: "c1", name: "旧分类" }],
    songs: [song("s1", "星图", ["歌手 A"], ["c1", "gone"])],
    videos: [
      {
        ...video("v1", "s1", "星图", { available: false }),
        bvid: "BV1",
        page: 1,
      },
      { ...video("v2", null, "无名曲"), bvid: "BV2", page: 1 },
    ],
  });
  assert.deepEqual(snapshot.categories, [category("c1", "旧分类")]);
  const index = indexCatalog(catalogForReading(snapshot));
  assert.deepEqual(
    searchCatalog(index, "", ["unrecorded"]).map(({ song }) => song.id),
    ["s1"],
  );
  assert.deepEqual([...index.songFacets.get("s1")].sort(), [
    c("c1"),
    "unrecorded",
  ]);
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
  const index = indexCatalog({
    version: "1",
    categories: [],
    uploaders: [{ mid: 7, name: "字幕组", updatedAt: "" }],
    songs: [song("s", "星图", ["歌手 A"], [])],
    videos: [
      video("a", "s", "星图 KTV", { uploaderMid: 7 }),
      video("b", "s", "星图 伴奏", { uploaderMid: 8 }),
    ],
  });
  assert.equal(index.facets.get("uploader:7")?.name, "字幕组");
  assert.equal(index.facets.get("uploader:8")?.name, "UID 8");
  assert.deepEqual(
    searchCatalog(index, "字幕组", []).flatMap(({ resources }) =>
      resources.map((item) => item.id),
    ),
    ["a"],
  );
  assert.deepEqual(searchCatalog(index, "UID 8", []), []);
  assert.deepEqual(
    searchCatalog(index, "", ["uploader:8"]).flatMap(({ resources }) =>
      resources.map((item) => item.id),
    ),
    ["b"],
  );
});

test("按审核状态筛选：只看已审核时未审核的资源不出现，没挂歌的资源也能按标题搜到", () => {
  const index = indexCatalog(
    catalogForReading({
      version: "1",
      categories: [],
      uploaders: [],
      songs: [song("s", "星图", ["歌手 A"], [])],
      videos: [
        video("ok", "s", "星图 KTV"),
        video("new", "s", "星图 新收录", { status: "unreviewed" }),
        video("loose", null, "无名曲 卡拉OK", { status: "unreviewed" }),
      ],
    }),
  );
  const ids = (query, selected) =>
    searchCatalog(index, query, selected).flatMap(({ resources }) =>
      resources.map((resource) => resource.id),
    );
  assert.deepEqual(ids("", ["status:reviewed"]), ["ok"]);
  assert.deepEqual(ids("", ["status:unreviewed"]), ["new", "loose"]);
  assert.deepEqual(
    searchCatalog(index, "无名曲", []).map(({ song }) => [
      song.id,
      song.unattached,
    ]),
    [["loose", true]],
  );
});

test("审核候选先比完整度，再比演唱者、命中长度和曲名，取前五首", () => {
  const lookup = candidateLookup([
    ...Array.from({ length: 5 }, (_, i) => song("partial" + i, "Blue", [], [])),
    song("longer", "Symphony", [], []),
    { ...song("alias", "交响曲", [], []), aliases: ["Blue Symphony"] },
    song("exact", "Blue Symphony", [], []),
    song("artist", "Blue Symphony", ["歌手甲"], []),
  ]);
  assert.deepEqual(
    lookup("【卡拉OK】Blue Symphony / 歌手甲").map((item) => item.id),
    ["artist", "exact", "alias", "longer", "partial0"],
  );
});

test("审核同名候选和逐个曲名、别名匹配一致，每首只出现一次", () => {
  const songs = [
    { ...song("excluded", "Palette", [], []), status: "excluded" },
    {
      ...song("alias", "パレット", [], []),
      aliases: ["Palette", "ＰＡＬＥＴＴＥ"],
    },
    song("short", "Ｒ", [], []),
    song("kana", "キラキラドリーム", [], []),
    {
      ...song("alias-kana", "二重の虹", [], []),
      aliases: ["ダブル レインボウ"],
    },
  ];
  const lookup = candidateLookup(songs);
  for (const title of [
    "【ニコカラ】Ｐａｌｅｔｔｅ (Off Vocal)",
    "【カラオケ】パレット",
    "【ニコカラ】R - Roselia",
    "【ニコカラ】r-906",
    "【ニコカラ】キラキラドリーメ On Vocal",
    "キラキラドレメム",
    "ダブルレインボー / Off Vocal",
    "【ニコカラ】Ｒ",
  ]) {
    const expected = songs.filter(
      (entry) =>
        entry.status !== "excluded" &&
        [entry.title, ...entry.aliases].some((name) =>
          matchesSongTitle(title, name),
        ),
    );
    assert.deepEqual(lookup(title), expected, title);
  }
});

test("审核候选分别匹配分 P 和总标题，分 P 完整命中优先，同一首歌只列一次", () => {
  const songs = [
    song("butterfly", "Butterfly", ["近江彼方"], []),
    song("rain", "Solitude Rain", ["桜坂しずく"], []),
    song("short", "深愛", [], []),
    song("seam", "I DO", [], []),
  ];
  const resources = [
    video("concert", null, "Butterfly(近江彼方) & Solitude Rain", {
      partTitle: "Solitude Rain Off Vocal",
      status: "unreviewed",
    }),
    video("short", null, "七小时 K 歌记录", {
      partTitle: "深愛",
      status: "unreviewed",
    }),
    video("seam", null, "アリバイ - SID", {
      partTitle: "off_vocal",
      status: "unreviewed",
    }),
  ];
  const rows = reviewQueue({ songs, videos: resources }, [], "unreviewed");
  const ids = (id) =>
    rows.find((row) => row.video.id === id).candidates.map((song) => song.id);
  assert.deepEqual(ids("concert"), ["rain", "butterfly"]);
  assert.deepEqual(ids("short"), ["short"]);
  assert.deepEqual(ids("seam"), []);
});

test("审核页每条资源只在一个分类里，未关联歌曲的资源给出同名歌曲作为候选，被排除的歌不当候选", () => {
  const snapshot = {
    version: "1",
    categories: [],
    songs: [
      song("s1", "Palette", ["島村卯月"], []),
      song("s2", "星图", ["歌手 A"], []),
      { ...song("s3", "Palette", ["重复导入"], []), status: "excluded" },
    ],
    videos: [
      { ...video("a", "s2", "星图 KTV"), status: "reviewed" },
      {
        ...video("b", null, "【ニコカラ】Palette – CINDERELLA GIRLS"),
        status: "unreviewed",
      },
      { ...video("c", "s2", "星图 报错的"), status: "unreviewed" },
      { ...video("d", null, "广告"), status: "rejected" },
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

test("审核角标总数：待入库、待审核与未处理报错去重，已排除与已处理报错不计", () => {
  const snapshot = {
    version: "1",
    categories: [],
    songs: [],
    videos: [
      { ...video("p", null, "待入库"), status: "pending" },
      { ...video("u", null, "待审核"), status: "unreviewed" },
      { ...video("r", null, "已审核"), status: "reviewed" },
      { ...video("rr", null, "已审核被报错"), status: "reviewed" },
      { ...video("ur", null, "待审核被报错"), status: "unreviewed" },
      { ...video("pr", null, "待入库被报错"), status: "pending" },
      { ...video("xr", null, "已排除被报错"), status: "rejected" },
    ],
  };
  const reports = ["rr", "ur", "pr", "xr"].map((videoId, index) => ({
    id: String(index),
    videoId,
    kind: "other",
    note: "",
  }));
  assert.equal(reviewBadgeTotal(snapshot, reports), 5);
  assert.equal(reviewBadgeTotal(snapshot, []), 4);
  assert.deepEqual(reviewCounts(snapshot, reports), {
    pending: 2,
    unreviewed: 1,
    reported: 4,
    rejected: 1,
  });
});

test("规则预审：待审核按完整程度排序，缺得多的在前并写明原因；待确认写明为什么不像卡拉 OK", () => {
  const snapshot = {
    version: "1",
    categories: [],
    songs: [song("s1", "星图", ["歌手 A"], [])],
    videos: [
      {
        ...video("fine", "s1", "星图 KTV"),
        vocal: "off",
        status: "unreviewed",
        durationSec: 240,
      },
      {
        ...video("loose", null, "星图 KTV"),
        vocal: "unknown",
        status: "unreviewed",
        durationSec: 240,
      },
      {
        ...video("long", "s1", "星图 KTV"),
        vocal: "on",
        status: "unreviewed",
        durationSec: 3600,
      },
      {
        ...video("amv", "s1", "【AMV】星图"),
        vocal: "on",
        status: "pending",
        durationSec: 240,
      },
      {
        ...video("tagged", "s1", "星图"),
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

test("总标题为主：未关联卡片用总标题并将分 P 标题记入别名可搜；资源展示与点歌名去重且不留孤立分隔符", () => {
  const snapshot = catalogForReading({
    version: "1",
    categories: [],
    uploaders: [],
    songs: [],
    videos: [
      video("p29", null, "纯K投屏教程之草菇烧笋制作", {
        page: 29,
        partTitle: "ゴキゲンParty Night",
      }),
      video("same", null, "SUPER NOVA", {
        page: 2,
        partTitle: "SUPER NOVA",
      }),
      video("single", null, "【ニコカラ】God knows... (Off Vocal)"),
    ],
  });
  const byId = new Map(snapshot.songs.map((item) => [item.id, item]));
  assert.equal(byId.get("p29").title, "纯K投屏教程之草菇烧笋制作");
  assert.deepEqual(byId.get("p29").aliases, ["ゴキゲンParty Night"]);
  assert.equal(byId.get("same").title, "SUPER NOVA");
  assert.deepEqual(byId.get("same").aliases, []);
  assert.equal(
    byId.get("single").title,
    "【ニコカラ】God knows... (Off Vocal)",
  );

  const index = indexCatalog(snapshot);
  assert.deepEqual(
    searchCatalog(index, "草菇烧笋", []).map(({ song }) => song.id),
    ["p29"],
  );
  assert.deepEqual(
    searchCatalog(index, "ゴキゲンParty Night", []).map(({ song }) => song.id),
    ["p29"],
  );

  assert.equal(
    resourceDisplayTitle({ title: "SUPER NOVA", partTitle: "unit live ver" }),
    "SUPER NOVA · unit live ver",
  );
  assert.equal(
    resourceDisplayTitle({ title: "SUPER NOVA", partTitle: "SUPER NOVA" }),
    "SUPER NOVA",
  );
  assert.equal(
    resourceDisplayTitle({ title: "God knows...", partTitle: "" }),
    "God knows...",
  );

  assert.equal(
    ktvSongTitle({
      video: video("v1", "s1", "SUPER NOVA", { partTitle: "unit live ver" }),
      trackTitle: "SUPER NOVA",
    }),
    "SUPER NOVA · unit live ver",
  );
  assert.equal(
    ktvSongTitle({
      video: video("v2", "s1", "SUPER NOVA", { partTitle: "SUPER NOVA" }),
      trackTitle: "SUPER NOVA",
    }),
    "SUPER NOVA",
  );
  assert.equal(
    ktvSongTitle({
      video: video("v3", "s1", "SUPER NOVA", { partTitle: "Off Vocal" }),
      trackTitle: "SUPER NOVA",
    }),
    "SUPER NOVA",
  );
});

test("artist: 和 -artist: 按完整名字精确匹配演唱者及别名（忽略大小写全半角空白），方向单向", () => {
  const index = indexCatalog(
    parseCatalog({
      version: "1",
      categories: [],
      uploaders: [],
      artists: [
        { id: "a_1", name: "沙綾", aliases: ["山吹沙綾", "大橋彩香"] },
        { id: "a_2", name: "島村卯月", aliases: ["大橋彩香"] },
        { id: "a_3", name: "唐可可", aliases: ["Liyuu"] },
        { id: "a_4", name: "優木せつ菜", aliases: ["楠木ともり", "林 鼓子"] },
        { id: "a_5", name: "蘭", aliases: ["美竹蘭", "佐倉綾音"] },
      ],
      songs: [
        song("saaya", "遠い音楽", ["沙綾"], []),
        song("uzuki", "S(mile)ING!", ["島村卯月"], []),
        song("ohashi", "ワガママMIRROR HEART", ["大橋彩香"], []),
        song("keke", "Tiny Stars", ["唐 可可"], []),
        song("setsuna", "CHASE!", ["優木せつ菜"], []),
        song("ran", "Scarlet Sky", ["蘭"], []),
        song("ranko", "華蕾夢ミル狂詩曲", ["神崎蘭子"], []),
      ],
      videos: [],
    }),
  );
  const ids = (query) =>
    searchCatalog(index, query, []).map(({ song }) => song.id);

  // 精确匹配：artist:蘭 只出蘭不出神崎蘭子；半个名字搜不到
  assert.deepEqual(ids("artist:蘭"), ["ran"]);
  assert.deepEqual(ids("artist:神崎"), []);
  assert.deepEqual(ids("artist:大橋"), []);

  // 通过完整别名命中（忽略大小写、全半角与空白）
  assert.deepEqual(ids("artist:大橋彩香"), ["uzuki", "ohashi", "saaya"]);
  assert.deepEqual(ids("artist:山吹沙綾"), ["saaya"]);
  assert.deepEqual(ids("artist:Liyuu"), ["keke"]);
  assert.deepEqual(ids("artist:ＬＩＹＵＵ"), ["keke"]);
  assert.deepEqual(ids("artist:林鼓子"), ["setsuna"]);
  assert.deepEqual(ids('artist:"林 鼓子"'), ["setsuna"]);

  // 直接搜演唱者也忽略空格
  assert.deepEqual(ids("artist:唐可可"), ["keke"]);
  assert.deepEqual(ids('artist:"唐 可可"'), ["keke"]);

  // 单向：搜角色名不带出声优本人名义的歌
  assert.deepEqual(ids("artist:沙綾"), ["saaya"]);

  // -artist: 排除同样精确匹配并适用别名与忽略空格
  assert.deepEqual(ids("-artist:蘭"), [
    "setsuna",
    "uzuki",
    "keke",
    "ohashi",
    "ranko",
    "saaya",
  ]);
  assert.deepEqual(ids("-artist:大橋彩香"), [
    "setsuna",
    "ran",
    "keke",
    "ranko",
  ]);
  assert.deepEqual(ids("-artist:唐可可"), [
    "setsuna",
    "ran",
    "uzuki",
    "ohashi",
    "ranko",
    "saaya",
  ]);
  assert.deepEqual(ids("-artist:沙綾"), [
    "setsuna",
    "ran",
    "uzuki",
    "keke",
    "ohashi",
    "ranko",
  ]);

  // 不带前缀的普通词搜索和下拉候选仍按包含匹配
  assert.deepEqual(ids("神崎"), ["ranko"]);
  assert.deepEqual(ids("大橋"), ["saaya", "uzuki", "ohashi"]);
  const choices = catalogChoices(index);
  assert.deepEqual(
    suggestSearch(choices, parseSearchQuery("artist:神崎")[0])
      .filter((group) => group.field === "artist")
      .flatMap((group) => group.items.map((item) => item.syntax)),
    ["artist:神崎蘭子"],
  );
});

test("不带前缀的普通词搜索通过演唱者别名命中，且与演唱者同级排序", () => {
  const index = indexCatalog({
    version: "1",
    categories: [],
    uploaders: [],
    artists: [
      { id: "a_1", name: "沙綾", aliases: ["大橋彩香"] },
      { id: "a_2", name: "優木せつ菜", aliases: ["林 鼓子"] },
    ],
    songs: [
      song("video-title", "甲", ["其他"], []),
      { ...song("keyword", "乙", ["其他"], []), keywords: ["大橋彩香"] },
      song("by-alias", "丙", ["沙綾"], []),
      song("by-artist", "丁", ["大橋彩香"], []),
      song("by-title", "大橋彩香の歌", ["其他"], []),
      song("setsuna", "CHASE!", ["優木せつ菜"], []),
    ],
    videos: [video("v1", "video-title", "大橋彩香 伴奏")],
  });
  const ids = (query) =>
    searchCatalog(index, query, []).map(({ song }) => song.id);

  // 曲名(0) < 演唱者/演唱者别名(1) < 关键词(2) < 资源标题(3)
  assert.deepEqual(ids("大橋彩香"), [
    "by-title",
    "by-alias",
    "by-artist",
    "keyword",
    "video-title",
  ]);
  // 普通词忽略空格匹配别名
  assert.deepEqual(ids("林鼓子"), ["setsuna"]);
});

test("搜索下拉候选的演唱者一组列出命中的别名，支持忽略空格高亮并去重", () => {
  const index = indexCatalog(
    parseCatalog({
      version: "1",
      categories: [],
      uploaders: [],
      artists: [
        { id: "a_1", name: "沙綾", aliases: ["山吹沙綾", "大橋彩香"] },
        { id: "a_2", name: "島村卯月", aliases: ["大橋彩香"] },
        { id: "a_3", name: "優木せつ菜", aliases: ["林 鼓子"] },
        { id: "a_4", name: "无歌角色", aliases: ["无歌声优"] },
      ],
      songs: [
        song("s1", "遠い音楽", ["沙綾"], []),
        song("s2", "S(mile)ING!", ["島村卯月"], []),
        song("s3", "Tiny Stars", ["唐 可可"], []),
        song("s4", "CHASE!", ["優木せつ菜"], []),
      ],
      videos: [],
    }),
  );
  const choices = catalogChoices(index);
  const artistSuggestions = (query) =>
    suggestSearch(choices, parseSearchQuery(query)[0])
      .filter((group) => group.field === "artist")
      .flatMap((group) => group.items);

  // 别名命中时列出别名本身，多位角色共用同一声优时去重
  const ohashi = artistSuggestions("artist:大橋");
  assert.deepEqual(ohashi, [
    {
      syntax: "artist:大橋彩香",
      label: ["", "大橋", "彩香"],
      detail: "",
    },
  ]);
  // 点选该候选可以搜出所有关联歌曲
  assert.deepEqual(
    searchCatalog(index, ohashi[0].syntax, []).map(({ song }) => song.id),
    ["s2", "s1"],
  );

  // 不带前缀也能在演唱者一组命中别名
  assert.deepEqual(
    artistSuggestions("大橋").map((item) => item.syntax),
    ["artist:大橋彩香"],
  );

  // 忽略空格匹配并正确高亮含空格的演唱者与别名
  assert.deepEqual(artistSuggestions("artist:唐可可"), [
    {
      syntax: 'artist:"唐 可可"',
      label: ["", "唐 可可", ""],
      detail: "",
    },
  ]);
  assert.deepEqual(artistSuggestions("artist:林鼓"), [
    {
      syntax: 'artist:"林 鼓子"',
      label: ["", "林 鼓", "子"],
      detail: "",
    },
  ]);

  // 曲库中没有歌曲的演唱者别名不混入候选
  assert.deepEqual(artistSuggestions("artist:无歌声优"), []);
});
