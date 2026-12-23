// 编辑模式的行为检查：在网页的编辑逻辑里改草稿，算出修改列表，
// 提交给真实的服务端接口（内存 PostgreSQL），再读回来看结果。
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createPinia, setActivePinia } from "pinia";
import { tokenHash } from "../../server/dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../tests/helpers/database.mjs";
import { searchCatalog } from "../src/domain/catalog/search.ts";
import { parseCatalog } from "../src/domain/catalog/snapshot.ts";
import { draftFrom } from "../src/domain/library/document.ts";
import { draftChanges } from "../src/domain/library/changes.ts";
import {
  createSongFromVideo,
  deleteCatalogItems,
  deletionFor,
  editableNames,
  editableKeywords,
  excludeSongs,
  renameSong,
  setVideoKeywords,
} from "../src/domain/library/edit-songs.ts";
import { moveResource } from "../src/domain/library/move-resource.ts";
import {
  applyArtistAliases,
  artistDialogListing,
  createArtist,
  deleteArtist,
  hasUnsavedArtistEdit,
  initialExpandedArtistKey,
  validateArtistName,
} from "../src/domain/library/edit-artists.ts";
import {
  addCategory,
  categoryUsage,
  deleteCategory,
  editCategory,
  makeCategory,
  mergeCategory,
  moveCategory,
  orderedSiblings,
  parentChoices,
  setVocal,
} from "../src/domain/library/edit-categories.ts";
import { useAccountStore } from "../src/features/account/account-store.ts";
import { useCatalogStore } from "../src/features/catalog/catalog-store.ts";
import { useEditingStore } from "../src/features/editing/editing-store.ts";

async function server() {
  const db = await openTestDatabase();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,role) VALUES($1,'editor','admin')",
    [profile],
  );
  await db.query(
    "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
    [tokenHash("t"), profile],
  );
  const api = createTestApp(db);
  const call = async (method, url, body) => {
    const response = await api.inject({
      method,
      url: "https://test.local/api" + url,
      headers: {
        Cookie: "__Host-atlas_session=t",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: response.statusCode, body: response.json() };
  };
  const read = async () => parseCatalog((await call("GET", "/library")).body);
  const submit = (changes) => call("POST", "/changes", { changes });
  /** 读取 → 在草稿上编辑 → 提交差异 → 返回读回的曲库 */
  async function editAndSave(operation) {
    const original = draftFrom(await read());
    const draft = draftFrom(original);
    operation(draft);
    const changes = draftChanges(original, draft);
    const saved = await submit(changes);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return { changes, library: await read() };
  }
  return { db, submit, read, editAndSave };
}

const seed = [
  { type: "category.create", id: "c_band", data: { name: "乐队" } },
  {
    type: "song.create",
    id: "s_source",
    data: { title: "源曲", artists: ["歌手"], categoryIds: ["c_band"] },
  },
  { type: "song.create", id: "s_target", data: { title: "目标曲" } },
  {
    type: "video.create",
    id: "v_one",
    data: {
      bvid: "BV1111111111",
      cid: 1001,
      page: 1,
      title: "原声",
      songId: "s_source",
      note: "保留备注",
      vocal: "on",
      keywords: ["LIVE"],
    },
  },
  {
    type: "video.create",
    id: "v_two",
    data: {
      bvid: "BV1111111111",
      cid: 1002,
      page: 2,
      title: "伴奏",
      songId: "s_source",
    },
  },
];

test("移动资源后它的链接、关键词、人声和备注不变，只换了所属歌曲", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const { library } = await editAndSave((draft) =>
      moveResource(draft, "v_one", "s_target"),
    );
    const moved = library.videos.find((video) => video.id === "v_one");
    assert.equal(moved.songId, "s_target");
    assert.equal(moved.url, "https://www.bilibili.com/video/BV1111111111/");
    assert.deepEqual(moved.keywords, ["LIVE"]);
    assert.equal(moved.vocal, "on");
    assert.equal(moved.note, "保留备注");
  } finally {
    await db.end();
  }
});

test("改歌名、演唱者、别名和关键词，资源关键词也能保存；都去重并去掉空白", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const { library } = await editAndSave((draft) => {
      renameSong(draft, "s_source", {
        title: " 新名字 ",
        artists: ["甲", " 乙 ", "甲", ""],
        aliases: ["别名", "别名", " 另一个 "],
        keywords: [" 某部 gal ", "某部 gal"],
      });
      setVideoKeywords(draft, "v_one", {
        keywords: ["LIVE", " 和声版 ", "LIVE"],
      });
    });
    const song = library.songs.find((item) => item.id === "s_source");
    assert.deepEqual(
      [song.title, song.artists, song.aliases, song.keywords],
      ["新名字", ["甲", "乙"], ["别名", "另一个"], ["某部 gal"]],
    );
    assert.deepEqual(
      library.videos.find((item) => item.id === "v_one").keywords,
      ["LIVE", "和声版"],
    );
  } finally {
    await db.end();
  }
});

test("含顿号、引号或斜杠的署名与别名按原样成项保存，演唱者可调序", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const credit = 'ハロー、ハッピーワールド！ / 乐队"X"';
    await submit([
      {
        type: "song.update",
        id: "s_source",
        data: {
          artists: [credit, "丙"],
          aliases: ["1/3の純情な感情", "别、名"],
        },
      },
      { type: "video.update", id: "v_one", data: { keywords: ["甲、乙"] } },
    ]);
    const saved = await editAndSave((draft) => {
      const names = editableNames(draft, "s_source");
      assert.deepEqual(names.artists, [credit, "丙"]);
      assert.deepEqual(names.aliases, ["1/3の純情な感情", "别、名"]);
      renameSong(draft, "s_source", {
        ...names,
        artists: ["丙", credit, "丁"],
      });
      const words = editableKeywords(draft, "v_one");
      assert.deepEqual(words.keywords, ["甲、乙"]);
      setVideoKeywords(draft, "v_one", {
        keywords: [...words.keywords, "LIVE"],
      });
    });
    const song = saved.library.songs.find((s) => s.id === "s_source");
    assert.deepEqual(song.artists, ["丙", credit, "丁"]);
    assert.deepEqual(song.aliases, ["1/3の純情な感情", "别、名"]);
    assert.deepEqual(
      saved.library.videos.find((v) => v.id === "v_one").keywords,
      ["甲、乙", "LIVE"],
    );
  } finally {
    await db.end();
  }
});

test("删除整首歌时连同它的资源一起删除，另一首歌不受影响", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const { library } = await editAndSave((draft) =>
      deleteCatalogItems(
        draft,
        deletionFor(draft, [{ kind: "track", id: "s_source" }]),
      ),
    );
    assert.deepEqual(
      library.songs.map((song) => song.id),
      ["s_target"],
    );
    assert.deepEqual(library.videos, []);
  } finally {
    await db.end();
  }
});

const parentOf = (library, id) =>
  library.categories.find((item) => item.id === id)?.parentId;
const categoriesOf = (library, id) =>
  library.songs.find((song) => song.id === id).categoryIds;
const target = [{ kind: "track", id: "s_target" }];

test("加下级分类时连同上级一起挂上，之后可以单独去掉；新建的上级先建", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const { changes, library } = await editAndSave((draft) => {
      // 先建下级再建上级，然后把下级挪进去：草稿里下级排在上级前面
      makeCategory(draft, "下级", "c_child");
      makeCategory(draft, "上级", "c_root");
      moveCategory(draft, "c_child", { inside: "c_root" });
      makeCategory(draft, "没用上的分类", "c_unused");
      assert.equal(addCategory(draft, target, "c_child"), 1);
      assert.deepEqual(
        draft.songs.find((song) => song.id === "s_target").categoryIds,
        ["c_root", "c_child"],
      );
      assert.equal(addCategory(draft, target, "c_child"), 0);
      const song = draft.songs.find((item) => item.id === "s_target");
      song.categoryIds = song.categoryIds.filter((id) => id !== "c_root");
    });
    assert.deepEqual(
      changes
        .filter((change) => change.type === "category.create")
        .map((change) => change.id),
      ["c_root", "c_unused", "c_child"],
    );
    assert.deepEqual(categoriesOf(library, "s_target"), ["c_child"]);
    assert.equal(parentOf(library, "c_child"), "c_root");
    assert.ok(
      library.categories.some((item) => item.id === "c_unused"),
      "新建的分类没挂到歌上也保存",
    );
  } finally {
    await db.end();
  }
});

test("草稿在新建和编辑时就指出全库的重名分类，拒绝的修改不写进草稿", () => {
  const draft = { categories: [], songs: [], videos: [] };
  makeCategory(draft, "Live", "c_live");
  editCategory(draft, "c_live", {
    name: "Live",
    aliases: ["舞台", "ΟΣ", "İ"],
    parentId: null,
  });
  makeCategory(draft, "企划", "c_project");
  const child = makeCategory(draft, "演出", "c_child", "c_project");
  const before = structuredClone(draft);
  for (const name of ["　ＬＩＶＥ　", "舞台", "ος", "i\u0307"]) {
    assert.throws(
      () => makeCategory(draft, name, "c_new", "c_project"),
      /分类「Live」/,
    );
    assert.throws(
      () =>
        editCategory(draft, child.id, {
          name: "新名",
          aliases: [name],
          parentId: null,
        }),
      /分类「Live」/,
    );
  }
  for (const aliases of [["新名"], ["Show", "ＳＨＯＷ"]]) {
    assert.throws(
      () =>
        editCategory(draft, child.id, {
          name: "新名",
          aliases,
          parentId: null,
        }),
      /分类「新名」/,
    );
  }
  assert.deepEqual(draft, before);
  editCategory(draft, "c_live", {
    name: "舞台",
    aliases: ["Live"],
    parentId: null,
  });
  assert.equal(
    draft.categories.find((item) => item.id === "c_live").name,
    "舞台",
  );
});

test("合并分类：歌曲改挂到目标，旧名留作别名，然后删掉旧分类", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit([
      ...seed,
      { type: "category.create", id: "c_dup", data: { name: "旧称" } },
      {
        type: "song.update",
        id: "s_target",
        data: { categoryIds: ["c_dup"] },
      },
    ]);
    const { changes, library } = await editAndSave((draft) =>
      mergeCategory(draft, "c_dup", "c_band"),
    );
    assert.deepEqual(
      changes.map((change) => change.type),
      ["category.update", "song.update", "category.delete"],
    );
    assert.equal(
      library.categories.find((item) => item.id === "c_dup"),
      undefined,
    );
    assert.deepEqual(categoriesOf(library, "s_target"), ["c_band"]);
    assert.deepEqual(
      library.categories.find((item) => item.id === "c_band").aliases,
      ["旧称"],
    );
  } finally {
    await db.end();
  }
});

const tree = [
  { type: "category.create", id: "c_a", data: { name: "甲" } },
  {
    type: "category.create",
    id: "c_b",
    data: { name: "乙", parentId: "c_a" },
  },
  {
    type: "category.create",
    id: "c_c",
    data: { name: "丙", parentId: "c_b" },
  },
  {
    type: "song.update",
    id: "s_target",
    data: { categoryIds: ["c_a", "c_b", "c_c"] },
  },
];

test("改上级：选项去掉自己和下级；上下级互换时按不成环的顺序提交", async () => {
  const { db, submit, read, editAndSave } = await server();
  try {
    await submit([...seed, ...tree]);
    const draft = draftFrom(await read());
    assert.deepEqual(
      parentChoices(draft, "c_a").map((item) => item.id),
      ["c_band"],
    );
    assert.throws(
      () =>
        editCategory(draft, "c_a", {
          name: "甲",
          aliases: [],
          parentId: "c_c",
        }),
      /自己的下级/,
    );
    const { changes, library } = await editAndSave((next) => {
      editCategory(next, "c_b", { name: "乙", aliases: [], parentId: null });
      editCategory(next, "c_a", {
        name: "甲",
        aliases: [" 别名 ", ""],
        parentId: "c_b",
      });
    });
    assert.deepEqual(
      changes.map((change) => change.id),
      ["c_b", "c_a"],
    );
    assert.equal(parentOf(library, "c_a"), "c_b");
    assert.equal(parentOf(library, "c_b"), null);
    assert.deepEqual(
      library.categories.find((item) => item.id === "c_a").aliases,
      ["别名"],
    );
  } finally {
    await db.end();
  }
});

test("移动分类：排在某个分类前面 / 后面，或放进它里面排在最后；那一层重新编号；不能放进自己的下级", () => {
  const draft = { categories: [], songs: [], videos: [] };
  for (const name of ["A", "B", "C"])
    makeCategory(draft, name, "c_" + name.toLowerCase());
  const order = (parent) =>
    orderedSiblings(draft, parent).map((item) => item.id);
  assert.deepEqual(order(null), ["c_a", "c_b", "c_c"]);
  moveCategory(draft, "c_c", { before: "c_a" });
  assert.deepEqual(order(null), ["c_c", "c_a", "c_b"]);
  moveCategory(draft, "c_c", { after: "c_a" });
  assert.deepEqual(order(null), ["c_a", "c_c", "c_b"]);
  assert.deepEqual(
    draft.categories.map((item) => [item.id, item.position]),
    [
      ["c_a", 0],
      ["c_b", 2],
      ["c_c", 1],
    ],
  );
  moveCategory(draft, "c_b", { inside: "c_a" });
  moveCategory(draft, "c_c", { after: "c_b" });
  assert.deepEqual(order(null), ["c_a"]);
  assert.deepEqual(order("c_a"), ["c_b", "c_c"]);
  assert.throws(
    () => moveCategory(draft, "c_a", { before: "c_b" }),
    /自己的下级/,
  );
  assert.throws(
    () => moveCategory(draft, "c_a", { inside: "c_c" }),
    /自己的下级/,
  );
  moveCategory(draft, "c_c", { inside: null });
  assert.deepEqual(order(null), ["c_a", "c_c"]);
  assert.deepEqual(order("c_a"), ["c_b"]);
});

test("保存顺序：新建和换到别的上级都排到最后，不额外提交顺序；拖到中间才提交一条 category.reorder，读回来和草稿一致", async () => {
  const { db, submit, editAndSave } = await server();
  const level = (library, parentId) =>
    library.categories
      .filter((item) => item.parentId === parentId)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
      .map((item) => item.id);
  const types = (changes) => changes.map((change) => change.type);
  try {
    await submit(seed);
    let saved = await editAndSave((draft) => {
      makeCategory(draft, "甲", "c_1");
      makeCategory(draft, "乙", "c_2");
    });
    assert.deepEqual(types(saved.changes), [
      "category.create",
      "category.create",
    ]);
    assert.deepEqual(level(saved.library, null), ["c_band", "c_1", "c_2"]);

    saved = await editAndSave((draft) =>
      moveCategory(draft, "c_2", { before: "c_band" }),
    );
    assert.deepEqual(types(saved.changes), ["category.reorder"]);
    assert.deepEqual(level(saved.library, null), ["c_2", "c_band", "c_1"]);

    saved = await editAndSave((draft) =>
      editCategory(draft, "c_1", { name: "甲", aliases: [], parentId: "c_2" }),
    );
    assert.deepEqual(types(saved.changes), ["category.update"]);

    let drafted;
    saved = await editAndSave((draft) => {
      moveCategory(draft, "c_band", { before: "c_1" });
      makeCategory(draft, "丙", "c_3", "c_2");
      drafted = { top: level(draft, null), under: level(draft, "c_2") };
    });
    assert.deepEqual(drafted.under, ["c_band", "c_1", "c_3"]);
    assert.deepEqual(level(saved.library, null), drafted.top);
    assert.deepEqual(level(saved.library, "c_2"), drafted.under);
  } finally {
    await db.end();
  }
});

test("删除分类连同下级一起删，歌上去掉这些分类；同一次删上下级只提交最上面的", async () => {
  const { db, submit, read, editAndSave } = await server();
  try {
    await submit([...seed, ...tree]);
    assert.deepEqual(categoryUsage(draftFrom(await read()), "c_b"), {
      categories: 2,
      songs: 1,
    });
    const { changes, library } = await editAndSave((draft) => {
      deleteCategory(draft, "c_c");
      deleteCategory(draft, "c_a");
    });
    assert.deepEqual(
      changes
        .filter((change) => change.type === "category.delete")
        .map((change) => change.id),
      ["c_a"],
    );
    assert.deepEqual(
      library.categories.map((item) => item.id),
      ["c_band"],
    );
    assert.deepEqual(categoriesOf(library, "s_target"), []);
  } finally {
    await db.end();
  }
});

test("删除前挪出去的下级不跟着删", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit([...seed, ...tree]);
    const { changes, library } = await editAndSave((draft) => {
      editCategory(draft, "c_c", { name: "丙", aliases: [], parentId: null });
      deleteCategory(draft, "c_a");
    });
    assert.deepEqual(
      changes.map((change) => [change.type, change.id]),
      [
        ["category.update", "c_c"],
        ["song.update", "s_target"],
        ["category.delete", "c_a"],
      ],
    );
    assert.deepEqual(library.categories.map((item) => item.id).sort(), [
      "c_band",
      "c_c",
    ]);
    assert.equal(parentOf(library, "c_c"), null);
    assert.deepEqual(categoriesOf(library, "s_target"), ["c_c"]);
  } finally {
    await db.end();
  }
});

test("没有改动时不提交任何修改", async () => {
  const { db, submit, read } = await server();
  try {
    await submit(seed);
    const original = draftFrom(await read());
    assert.deepEqual(draftChanges(original, draftFrom(original)), []);
  } finally {
    await db.end();
  }
});

test("别人先改过同一首歌时，基于旧副本的保存整批不生效", async () => {
  const { db, submit, read } = await server();
  try {
    await submit(seed);
    const original = draftFrom(await read());
    await submit([
      { type: "song.update", id: "s_target", data: { note: "别人改的" } },
    ]);
    const draft = draftFrom(original);
    renameSong(draft, "s_target", {
      title: "我的",
      artists: "",
      aliases: "",
      keywords: "",
    });
    moveResource(draft, "v_two", "s_target");
    const result = await submit(draftChanges(original, draft));
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "STALE");
    const library = await read();
    assert.equal(
      library.songs.find((song) => song.id === "s_target").title,
      "目标曲",
    );
    assert.equal(
      library.videos.find((video) => video.id === "v_two").songId,
      "s_source",
      "同一批里的其他修改也没有生效",
    );
  } finally {
    await db.end();
  }
});

test("把没挂歌的资源建成一首新歌，资源挂到新歌下", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit([
      {
        type: "video.create",
        id: "v_loose",
        data: { bvid: "BV1333333333", cid: 1001, title: "某首歌 卡拉OK" },
      },
    ]);
    const { library } = await editAndSave((draft) =>
      createSongFromVideo(draft, "v_loose", "s_made"),
    );
    assert.equal(
      library.songs.find((song) => song.id === "s_made").title,
      "某首歌 卡拉OK",
    );
    assert.equal(library.videos[0].songId, "s_made");
  } finally {
    await db.end();
  }
});

test("排除没挂资源的歌后，前台看不到它；挂着资源的歌不能排除", async () => {
  const { db, submit, read, editAndSave } = await server();
  try {
    await submit(seed);
    const draft = draftFrom(await read());
    assert.throws(
      () => excludeSongs(draft, [{ kind: "track", id: "s_source" }]),
      /「源曲」上还挂着资源/,
    );
    const { library } = await editAndSave((next) =>
      assert.equal(excludeSongs(next, [{ kind: "track", id: "s_target" }]), 1),
    );
    assert.deepEqual(
      library.songs.map((song) => song.id),
      ["s_source"],
    );
  } finally {
    await db.end();
  }
});

test("人声拖到歌曲上只改当前筛选下列出的资源，被筛掉的不动；没有筛选时改全部", () => {
  const draft = () => ({
    songs: [{ id: "s_emotion" }],
    videos: [
      { id: "v_live", songId: "s_emotion", vocal: "unknown" },
      { id: "v_live_p2", songId: "s_emotion", vocal: "unknown" },
      { id: "v_off", songId: "s_emotion", vocal: "off" },
    ],
  });
  const song = [{ kind: "track", id: "s_emotion" }];
  const filtered = draft();
  assert.equal(
    setVocal(filtered, song, "on", new Set(["v_live", "v_live_p2"])),
    2,
  );
  assert.deepEqual(
    filtered.videos.map((video) => video.vocal),
    ["on", "on", "off"],
  );
  const all = draft();
  assert.equal(setVocal(all, song, "on"), 3);
});

test("演唱者别名弹窗列表合并表内与曲库演唱者，有别名的在前，置顶当前歌曲并自动展开首个无别名的", () => {
  const draft = {
    categories: [],
    artists: [
      {
        id: "a_1",
        name: "沙綾",
        aliases: ["山吹沙綾", "大橋彩香"],
        updatedAt: "",
      },
      { id: "a_2", name: "唐 可可", aliases: ["Liyuu"], updatedAt: "" },
      { id: "a_3", name: "空别名角色", aliases: [], updatedAt: "" },
    ],
    songs: [
      { id: "s_1", artists: ["Poppin'Party", "沙綾", "安達垣愛姫"] },
      { id: "s_2", artists: ["唐可可"] },
    ],
    videos: [],
  };

  // 默认列表：有别名的在前，其余在后，忽略空格去重（唐可可与唐 可可不重复）
  const plain = artistDialogListing(draft);
  assert.deepEqual(plain.pinned, []);
  assert.deepEqual(
    plain.rest.map((entry) => [
      entry.name,
      entry.inTable,
      entry.aliases.length > 0,
    ]),
    [
      ["沙綾", true, true],
      ["唐 可可", true, true],
      ["空别名角色", true, false],
      ["Poppin'Party", false, false],
      ["安達垣愛姫", false, false],
    ],
  );

  // 搜索按名称与别名匹配，忽略空格与大小写
  assert.deepEqual(
    artistDialogListing(draft, { query: "唐可可" }).filtered.map((e) => e.name),
    ["唐 可可"],
  );
  assert.deepEqual(
    artistDialogListing(draft, { query: "大橋" }).filtered.map((e) => e.name),
    ["沙綾"],
  );
  assert.deepEqual(
    artistDialogListing(draft, { query: "liyuu" }).filtered.map((e) => e.name),
    ["唐 可可"],
  );

  // 从歌曲行内编辑进入：置顶当前歌曲的演唱者（含尚未保存到草稿的新演唱者），展开首个无别名的
  const fromSong = artistDialogListing(draft, {
    pinnedNames: ["沙綾", "安達垣愛姫", "新输入角色"],
  });
  assert.deepEqual(
    fromSong.pinned.map((e) => e.name),
    ["沙綾", "安達垣愛姫", "新输入角色"],
  );
  assert.equal(initialExpandedArtistKey(fromSong.pinned), "安達垣愛姫");
  assert.ok(!fromSong.rest.some((e) => e.name === "沙綾"));
  assert.ok(!fromSong.rest.some((e) => e.name === "安達垣愛姫"));
});

test("演唱者别名草稿编辑：新建判重、清空别名保留已有行、无行时不建空行、删除不影响歌曲", async () => {
  const { db, submit, read, editAndSave } = await server();
  try {
    await submit([
      {
        type: "song.create",
        id: "s_saaya",
        data: { title: "遠い音楽", artists: ["沙綾", "Poppin'Party"] },
      },
      {
        type: "artist.create",
        id: "a_keke",
        data: { name: "唐 可可", aliases: ["Liyuu"] },
      },
    ]);

    // 1. 尚无行的演唱者清空应用不新建；有别名才新建；手动新建按服务端规则判重
    const first = await editAndSave((draft) => {
      assert.match(
        validateArtistName(draft.artists, "唐可可") ?? "",
        /已有同名演唱者「唐 可可」/,
      );
      assert.match(validateArtistName(draft.artists, "ＴＯＲＡ") ?? "", /^$/);
      assert.equal(applyArtistAliases(draft, "Poppin'Party", []), "noop");
      assert.equal(
        applyArtistAliases(draft, "沙綾", ["山吹沙綾", "大橋彩香"]),
        "created",
      );
      createArtist(draft, "優木せつ菜", ["楠木ともり", "林 鼓子"]);
    });
    assert.deepEqual(
      first.changes.map((c) => c.type),
      ["artist.create", "artist.create"],
    );
    assert.deepEqual(
      new Map(first.library.artists.map((a) => [a.name, a.aliases])),
      new Map([
        ["唐 可可", ["Liyuu"]],
        ["沙綾", ["山吹沙綾", "大橋彩香"]],
        ["優木せつ菜", ["楠木ともり", "林 鼓子"]],
      ]),
    );

    // 2. 已有行把别名清空后应用，保留该行且 aliases 为空数组（不删除）
    const cleared = await editAndSave((draft) => {
      assert.equal(applyArtistAliases(draft, "沙綾", []), "updated");
    });
    assert.deepEqual(
      cleared.changes.map((c) => c.type),
      ["artist.update"],
    );
    const saayaRow = cleared.library.artists.find((a) => a.name === "沙綾");
    assert.ok(saayaRow);
    assert.deepEqual(saayaRow.aliases, []);

    // 3. 删除整行并可撤回（撤回后无差异）；确认删除后歌曲不受影响
    const original = draftFrom(await read());
    const draft = draftFrom(original);
    assert.equal(deleteArtist(draft, saayaRow.id), true);
    assert.equal(draftChanges(original, draft).length, 1);
    assert.equal(draftChanges(original, original).length, 0);

    const removed = await editAndSave((next) => {
      assert.equal(deleteArtist(next, saayaRow.id), true);
    });
    assert.deepEqual(
      removed.changes.map((c) => c.type),
      ["artist.delete"],
    );
    assert.equal(
      removed.library.artists.some((a) => a.name === "沙綾"),
      false,
    );
    assert.deepEqual(
      removed.library.songs.find((s) => s.id === "s_saaya").artists,
      ["沙綾", "Poppin'Party"],
    );
  } finally {
    await db.end();
  }
});

test("演唱者并发冲突时服务端返回 ARTIST_NAME_EXISTS 和 STALE，整批不生效", async () => {
  const { db, submit, read } = await server();
  try {
    await submit([
      {
        type: "artist.create",
        id: "a_keke",
        data: { name: "唐 可可", aliases: ["Liyuu"] },
      },
    ]);

    // 并发新建同名（差空格）→ 409 ARTIST_NAME_EXISTS
    const base = draftFrom(await read());
    await submit([
      {
        type: "artist.create",
        id: "a_other",
        data: { name: "林 鼓子", aliases: ["ここちゃん"] },
      },
    ]);
    const dupDraft = draftFrom(base);
    createArtist(dupDraft, "林鼓子", ["别名"]);
    const dupRes = await submit(draftChanges(base, dupDraft));
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.code, "ARTIST_NAME_EXISTS");

    // 别人先改过同一行 → 409 STALE
    const staleBase = draftFrom(await read());
    const keke = staleBase.artists.find((a) => a.id === "a_keke");
    await submit([
      {
        type: "artist.update",
        id: "a_keke",
        expected: keke.updatedAt,
        data: { aliases: ["Liyuu", "唐可可"] },
      },
    ]);
    const staleDraft = draftFrom(staleBase);
    applyArtistAliases(staleDraft, "唐 可可", ["另一份修改"]);
    const staleRes = await submit(draftChanges(staleBase, staleDraft));
    assert.equal(staleRes.status, 409);
    assert.equal(staleRes.body.code, "STALE");
    const after = await read();
    assert.deepEqual(after.artists.find((a) => a.id === "a_keke").aliases, [
      "Liyuu",
      "唐可可",
    ]);
  } finally {
    await db.end();
  }
});

test("演唱者行内编辑或新建有未应用改动时识别为脏状态，未改动时允许自由切换", () => {
  const cleanRow = {
    creating: false,
    expandedKey: "沙綾",
    newName: "",
    aliases: ["山吹沙綾", "大橋彩香"],
    initialAliases: ["山吹沙綾", "大橋彩香"],
    aliasDraft: "",
  };
  assert.equal(hasUnsavedArtistEdit(cleanRow), false);
  assert.equal(
    hasUnsavedArtistEdit({ ...cleanRow, aliases: ["山吹沙綾"] }),
    true,
  );
  assert.equal(
    hasUnsavedArtistEdit({ ...cleanRow, aliasDraft: "はっしー" }),
    true,
  );
  assert.equal(hasUnsavedArtistEdit({ ...cleanRow, aliasDraft: "   " }), false);

  const cleanCreate = {
    creating: true,
    expandedKey: null,
    newName: "",
    aliases: [],
    initialAliases: [],
    aliasDraft: "",
  };
  assert.equal(hasUnsavedArtistEdit(cleanCreate), false);
  assert.equal(
    hasUnsavedArtistEdit({ ...cleanCreate, newName: "星野アイ" }),
    true,
  );
  assert.equal(
    hasUnsavedArtistEdit({ ...cleanCreate, aliases: ["高橋李依"] }),
    true,
  );
  assert.equal(
    hasUnsavedArtistEdit({ ...cleanCreate, aliasDraft: "高橋" }),
    true,
  );
});

test("编辑期间改曲名，歌留在原位，新建的歌也一样；保存后按新曲名排", async (t) => {
  let library = {
    version: "1",
    categories: [],
    uploaders: [],
    songs: ["C", "A", "B"].map((title) => ({
      id: "s_" + title,
      title,
      artists: [],
      aliases: [],
      categoryIds: [],
      status: "active",
    })),
    videos: [
      {
        id: "v_new",
        songId: null,
        bvid: "BV1xx411c7mD",
        page: 1,
        title: "A",
        partTitle: "",
        status: "reviewed",
      },
    ],
  };
  setActivePinia(createPinia());
  const catalog = useCatalogStore(),
    edit = useEditingStore();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "/api/changes") {
      library = { ...library, ...draftFrom(edit.draft.data) };
      return Response.json({});
    }
    return Response.json(
      url === "/api/library" ? library : { username: "editor", role: "admin" },
    );
  });
  await useAccountStore().initialize(true);
  await catalog.initialize(true);
  await edit.begin();
  const listed = () =>
    searchCatalog(edit.index, "", []).map(({ song }) => song.id);
  const rename = (id, title) => {
    edit.toggleInline(id, "name");
    edit.inline.values.title = title;
    edit.applyInline();
  };

  const before = ["s_A", "s_B", "s_C", "v_new"];
  assert.deepEqual(listed(), before);
  rename("s_A", "Y");
  assert.deepEqual(listed(), before);
  rename("s_A", "Z");
  assert.deepEqual(listed(), before);
  edit.undo();
  assert.deepEqual(listed(), before);

  edit.change((next) => createSongFromVideo(next.data, "v_new", "s_new"));
  assert.deepEqual(listed(), ["s_A", "s_B", "s_C", "s_new"]);
  rename("s_new", "0");
  assert.deepEqual(listed(), ["s_A", "s_B", "s_C", "s_new"]);

  assert.equal(await edit.save(), true);
  assert.equal(edit.active, false);
  assert.deepEqual(listed(), ["s_new", "s_B", "s_C", "s_A"]);
});
