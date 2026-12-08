// 编辑模式的行为检查：在网页的编辑逻辑里改草稿，算出修改列表，
// 提交给真实的服务端接口（内存 PostgreSQL），再读回来看结果。
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { tokenHash } from "#atlas-server/dist/modules/accounts/credentials.js";
import { createTestApp } from "../helpers/server-api.mjs";
import { openTestDatabase } from "../helpers/database.mjs";
import { parseCatalog } from "../../apps/web/src/domain/catalog/snapshot.ts";
import { draftFrom } from "../../apps/web/src/domain/library/document.ts";
import { draftChanges } from "../../apps/web/src/domain/library/changes.ts";
import {
  createSongFromVideo,
  deleteCatalogItems,
  deletionFor,
  excludeSongs,
  renameSong,
  setVideoKeywords,
} from "../../apps/web/src/domain/library/edit-songs.ts";
import { moveResource } from "../../apps/web/src/domain/library/move-resource.ts";
import {
  assignTag,
  editTag,
  makeTag,
  prepareTags,
} from "../../apps/web/src/domain/library/edit-tags.ts";

async function server() {
  const db = await openTestDatabase();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,'editor',false,'admin')",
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
    prepareTags(draft);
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
    data: { title: "源曲", artist: "歌手", categoryIds: ["c_band"] },
  },
  { type: "song.create", id: "s_target", data: { title: "目标曲" } },
  {
    type: "video.create",
    id: "v_one",
    data: {
      bvid: "BV1111111111",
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
    data: { bvid: "BV1111111111", page: 2, title: "伴奏", songId: "s_source" },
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
        artist: "甲、 乙 、",
        aliases: "别名、别名、 另一个 ",
        keywords: " 某部 gal 、某部 gal",
      });
      setVideoKeywords(draft, "v_one", { keywords: "LIVE、 和声版 、LIVE" });
    });
    const song = library.songs.find((item) => item.id === "s_source");
    assert.deepEqual(
      [song.title, song.artist, song.aliases, song.keywords],
      ["新名字", "甲、乙", ["别名", "另一个"], ["某部 gal"]],
    );
    assert.deepEqual(
      library.videos.find((item) => item.id === "v_one").keywords,
      ["LIVE", "和声版"],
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

test("新建的分类用上才会保存，没用上的直接丢弃", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit(seed);
    const { library } = await editAndSave((draft) => {
      makeTag(draft, "用上的分类", "c_used");
      makeTag(draft, "没用上的分类", "c_unused");
      assignTag(draft, { kind: "track", id: "s_target" }, "c_used");
    });
    const names = library.tags.map((tag) => tag.name);
    assert.ok(names.includes("用上的分类"));
    assert.ok(!names.includes("没用上的分类"));
    assert.deepEqual(
      library.songs.find((song) => song.id === "s_target").tagIds,
      ["c_used"],
    );
  } finally {
    await db.end();
  }
});

test("把分类改成已有分类的名字会合并：原来挂的地方改挂到已有分类，旧名留作别名", async () => {
  const { db, submit, editAndSave } = await server();
  try {
    await submit([
      ...seed,
      {
        type: "category.create",
        id: "c_dup",
        data: { name: "旧称" },
      },
      {
        type: "song.update",
        id: "s_target",
        data: { categoryIds: ["c_dup"] },
      },
    ]);
    const { changes, library } = await editAndSave((draft) =>
      editTag(draft, "c_dup", "乐队", "企划", []),
    );
    assert.deepEqual(
      changes.map((change) => change.type),
      ["category.update", "song.update", "category.delete"],
    );
    assert.equal(
      library.tags.find((tag) => tag.id === "c_dup"),
      undefined,
    );
    assert.deepEqual(
      library.songs.find((song) => song.id === "s_target").tagIds,
      ["c_band"],
    );
    assert.deepEqual(library.tags.find((tag) => tag.id === "c_band").aliases, [
      "旧称",
    ]);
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
      artist: "",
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
        data: { bvid: "BV1333333333", title: "某首歌 卡拉OK" },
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
