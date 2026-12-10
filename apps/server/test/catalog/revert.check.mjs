import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tokenHash } from "../../dist/modules/accounts/credentials.js";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

async function setup(t) {
  const db = await openTestDatabase();
  const api = createTestApp(db);
  t.after(async () => {
    await api.close();
    await db.end();
  });
  const actors = {};
  for (const who of ["admin", "admin2", "A", "B", "C"]) {
    const id = randomUUID();
    actors[who] = "user:" + id;
    await db.query(
      "INSERT INTO profiles(id,username,must_change_password,role) VALUES($1,$2,false,$3)",
      [id, who, who.startsWith("admin") ? "admin" : "trusted"],
    );
    await db.query(
      "INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 hour')",
      [tokenHash(who), id],
    );
  }
  async function call(method, url, body, who = "admin") {
    const response = await api.inject({
      method,
      url: "/api" + url,
      headers: {
        Authorization: "Bearer " + who,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
    assert.ok(
      response.statusCode < 300,
      url + " " + response.statusCode + " " + response.body,
    );
    return response.json();
  }
  async function change(type, id, data, who = "admin") {
    await call("POST", "/changes", { changes: [{ type, id, data }] }, who);
    const [log] = await call(
      "GET",
      "/audit?" + new URLSearchParams({ entity: type.split(".")[0], id }),
    );
    return log.id;
  }
  const audit = (params = {}) =>
    call("GET", "/admin/audit?" + new URLSearchParams(params));
  const batch = (batchId, outcome) =>
    audit({ batchId, ...(outcome ? { outcome } : {}) }).then((r) => r.items);
  const run = (auditIds, apply, who) =>
    call("POST", "/admin/revert", { auditIds, apply }, who);
  const library = () => call("GET", "/library?all=1");
  const song = async (id) =>
    (await library()).songs.find((item) => item.id === id);
  return { db, actors, call, change, audit, batch, run, library, song };
}
const videoData = { title: "伴奏", bvid: "BV1xx411c7mD", cid: 733, page: 2 };

test("连续改曲名可整段撤回，另一人修正的备注能从部分撤回日志里查到", async (t) => {
  const { actors, change, run, song, batch, audit } = await setup(t);
  const id = "s_spring";
  await change("song.create", id, {
    title: "春日影",
    artists: ["原唱、组合", "嘉宾"],
  });
  const first = await change(
    "song.update",
    id,
    { title: "暂名", artists: ["误填"], note: "误填" },
    "A",
  );
  const second = await change("song.update", id, { title: "待删" }, "A");
  const fixed = await change("song.update", id, { note: "修正" }, "C");
  const result = await run([first, second], true);
  assert.equal((await song(id)).title, "春日影");
  assert.deepEqual((await song(id)).artists, ["原唱、组合", "嘉宾"]);
  assert.equal((await song(id)).note, "修正");
  const [partial] = await batch(result.batchId, "skipped");
  assert.equal(partial.id, first);
  assert.equal(partial.revertStatus, "partial");
  const [note] = partial.fields;
  assert.equal(note.field, "note");
  assert.equal(note.current, "修正");
  assert.deepEqual(
    [
      note.blockedBy.auditId,
      note.blockedBy.actor,
      note.blockedBy.before,
      note.blockedBy.after,
    ],
    [fixed, actors.C, "误填", "修正"],
  );
  assert.deepEqual(
    (
      await audit({ entityId: id, action: "update", revertStatus: "full" })
    ).items.map((i) => i.id),
    [second],
  );
  const retry = await run([second, second], true);
  const [already] = await batch(retry.batchId, "alreadyReverted");
  assert.equal(already.fields[0].previousBatchId, result.batchId);
  const [inverse] = (await audit({ entityId: id, action: "revert" })).items;
  assert.equal(inverse.revertBatchId, result.batchId);
  assert.equal(inverse.actor, actors.admin);
  assert.equal(already.fields[0].reverseId, inverse.id);
});

test("编辑战可选一个人或两个人，筛选和分页不会改变字段历史", async (t) => {
  const { actors, change, run, song, audit, batch } = await setup(t);
  for (const id of ["s_one", "s_both"]) {
    await change("song.create", id, { title: "原名" });
    const first = await change("song.update", id, { title: "甲" }, "A");
    const middle = await change("song.update", id, { title: "乙" }, "B");
    const last = await change("song.update", id, { title: "丙" }, "A");
    const filter = [
      ["entityId", id],
      ["action", "update"],
      ["actor", actors.A],
      ["actor", actors.B],
      ["limit", "2"],
    ];
    const page = await audit(filter);
    const rest = await audit([...filter, ["cursor", page.nextCursor]]);
    assert.deepEqual(
      [...page.items, ...rest.items].map((i) => i.id),
      [last, middle, first],
    );
    assert.equal(rest.nextCursor, null);
    const inRange = await audit([
      ...filter,
      ["from", rest.items[0].at],
      ["to", page.items[1].at],
    ]);
    assert.deepEqual(
      inRange.items.map((i) => i.id),
      [first],
    );
    if (id === "s_one") {
      const result = await run([first, last], true);
      assert.equal((await song(id)).title, "乙");
      assert.equal(
        (await batch(result.batchId, "skipped"))[0].fields[0].blockedBy.auditId,
        middle,
      );
    } else {
      const result = await run([first, middle, last], true);
      assert.equal((await song(id)).title, "原名");
      assert.deepEqual(
        (await batch(result.batchId, "applied")).map((i) => i.revertStatus),
        ["full", "full", "full"],
      );
    }
  }
});

test("两人改回同名也会停在第三人的修正处，复查后可把修正和旧日志另选一批", async (t) => {
  const { change, run, song, batch } = await setup(t);
  const id = "s_third";
  await change("song.create", id, { title: "原名" });
  const first = await change("song.update", id, { title: "甲" }, "A");
  const corrected = await change("song.update", id, { title: "校订名" }, "C");
  const b = await change("song.update", id, { title: "乙" }, "B");
  const a = await change("song.update", id, { title: "甲" }, "A");
  const result = await run([a, first, b], true);
  assert.equal((await song(id)).title, "校订名");
  const [skipped] = await batch(result.batchId, "skipped");
  assert.equal(skipped.id, first);
  assert.equal(skipped.fields[0].blockedBy.auditId, corrected);
  await run([first, corrected], true);
  assert.equal((await song(id)).title, "原名");
});

test("预览不改曲库，执行会保留预览之后的新编辑", async (t) => {
  const { change, run, song, batch, audit } = await setup(t);
  const id = "s_preview";
  await change("song.create", id, { title: "原名" });
  const edited = await change("song.update", id, { title: "暂名" }, "A");
  const preview = await run([edited]);
  assert.equal(preview.batchId, null);
  const [field] = preview.items[0].fields;
  assert.deepEqual(
    [
      field.field,
      field.before,
      field.after,
      field.current,
      field.target,
      field.outcome,
    ],
    ["title", "原名", "暂名", "暂名", "原名", "wouldRevert"],
  );
  assert.equal((await song(id)).title, "暂名");
  assert.deepEqual(
    (
      await audit({ entityId: id, action: "update", revertStatus: "none" })
    ).items.map((i) => i.id),
    [edited],
  );
  const fresh = await change("song.update", id, { title: "正式名" }, "C");
  const result = await run([edited], true);
  assert.equal((await song(id)).title, "正式名");
  assert.equal(
    (await batch(result.batchId, "skipped"))[0].fields[0].blockedBy.auditId,
    fresh,
  );
});

test("撤回新建会保留后来挂上的资源，同批撤掉挂载后才可删除歌曲", async (t) => {
  const { change, run, library, batch } = await setup(t);
  const song = await change("song.create", "s_link", { title: "歌" }, "A");
  await change("video.create", "v_link", videoData);
  const link = await change(
    "video.update",
    "v_link",
    { songId: "s_link" },
    "B",
  );
  const detached = await change("video.update", "v_link", { songId: null });
  const reattached = await change("video.update", "v_link", {
    songId: "s_link",
  });
  await run([reattached], true);
  await run([detached], true);
  const preview = await run([song]);
  assert.equal(preview.items[0].fields[0].blockedBy.auditId, link);

  // 本批抵消了一次摘下、一次挂回，留下的引用仍来自最早那次挂载。
  const unlinked = await change("video.update", "v_link", { songId: null });
  const linkedAgain = await change("video.update", "v_link", {
    songId: "s_link",
  });
  const refused = await run([song, unlinked, linkedAgain], true);
  const [kept] = await batch(refused.batchId, "skipped");
  assert.deepEqual(kept.fields[0].references, ["v_link"]);
  assert.equal(kept.fields[0].blockedBy.auditId, link);
  assert.equal((await library()).videos[0].songId, "s_link");
  await run([song, kept.fields[0].blockedBy.auditId], true);
  const got = await library();
  assert.deepEqual(got.songs, []);
  assert.equal(got.videos[0].songId, null);
});

test("删除的资源按原 ID 恢复，分 P 身份被另一个资源占用时可复查", async (t) => {
  const { change, run, library, batch } = await setup(t);
  await change("video.create", "v_old", videoData);
  const deletion = await change("video.delete", "v_old", undefined, "A");
  const replacement = await change("video.create", "v_reupload", {
    ...videoData,
    page: 1,
  });
  const result = await run([deletion], true);
  assert.deepEqual(
    (await library()).videos.map((v) => v.id),
    ["v_reupload"],
  );
  const [kept] = await batch(result.batchId, "skipped");
  assert.deepEqual(kept.fields[0].references, ["v_reupload"]);
  const restored = await run([deletion, replacement], true);
  const [original] = (await library()).videos;
  assert.deepEqual(
    [original.id, original.bvid, original.cid, original.page],
    ["v_old", videoData.bvid, videoData.cid, 2],
  );
  assert.deepEqual(
    (await batch(restored.batchId, "applied")).map((i) => i.id),
    [replacement, deletion],
  );
});

test("分类日志留给人工处理，恢复歌曲的挂载时只跳过已经删除的分类", async (t) => {
  const { change, run, song, batch, audit, library } = await setup(t);
  for (const id of ["c_lost", "c_kept", "c_added"])
    await change("category.create", id, { name: id });
  await change("song.create", "s_cat", {
    title: "歌",
    categoryIds: ["c_lost", "c_kept"],
  });
  const removed = await change(
    "song.update",
    "s_cat",
    { categoryIds: [] },
    "A",
  );
  const deleted = await change("category.delete", "c_lost", undefined, "B");
  await change("song.update", "s_cat", { categoryIds: ["c_added"] }, "C");
  const selection = [removed, deleted];
  const preview = await run(selection);
  assert.equal(
    preview.items.find((i) => i.auditId === deleted).outcome,
    "unsupported",
  );
  const result = await run(selection, true);
  assert.deepEqual((await song("s_cat")).categoryIds, ["c_added", "c_kept"]);
  assert.ok(!(await library()).categories.some((c) => c.id === "c_lost"));
  const [category] = await batch(result.batchId, "unsupported");
  assert.equal(category.id, deleted);
  assert.equal(category.fields[0].reason, "分类操作不支持撤回，请手动调整");
  const [songEdit] = await batch(result.batchId, "skipped");
  assert.equal(songEdit.revertStatus, "partial");
  assert.deepEqual(
    songEdit.fields.map((f) => [f.field, f.reason]),
    [["category:c_lost", "分类已不存在"]],
  );
  assert.deepEqual(
    (
      await audit({ entity: "category", entityId: "c_lost", action: "delete" })
    ).items.map((i) => i.id),
    [deleted],
  );
});

test("分类删除后可以撤回带该分类的新建歌曲", async (t) => {
  const { change, run, song, library, batch } = await setup(t);
  await change("category.create", "c_kept", { name: "保留" });
  await change("category.create", "c_gone", { name: "后来删除" });
  const created = await change("song.create", "s_categorized", {
    title: "一首歌",
    categoryIds: ["c_kept", "c_gone"],
  });
  await change("category.delete", "c_gone");
  assert.deepEqual((await song("s_categorized")).categoryIds, ["c_kept"]);
  const preview = await run([created]);
  assert.equal(preview.items[0].outcome, "wouldRevert");
  const result = await run([created], true);
  assert.equal(await song("s_categorized"), undefined);
  assert.deepEqual(
    (await library()).categories.map((category) => category.id),
    ["c_kept"],
  );
  assert.deepEqual(
    (await batch(result.batchId, "applied")).map((log) => log.id),
    [created],
  );
});

test("原 ID 被占用或原歌曲已删除时跳过恢复，同批其他操作仍生效", async (t) => {
  const { change, run, song, library, batch } = await setup(t);
  await change("song.create", "s_reused", { title: "旧歌" });
  const occupied = await change("song.delete", "s_reused");
  const newSong = await change("song.create", "s_reused", {
    title: "占用原 ID 的新歌",
  });
  await change("song.create", "s_missing", { title: "后来删除的歌" });
  await change("video.create", "v_old", { ...videoData, songId: "s_missing" });
  const missing = await change("video.delete", "v_old");
  await change("song.delete", "s_missing");
  await change("song.create", "s_edit", { title: "保留", note: "原备注" });
  const edit = await change("song.update", "s_edit", { note: "误填" });
  const ids = [occupied, missing, edit];
  const preview = await run(ids);
  assert.deepEqual(
    new Map(preview.items.map((item) => [item.auditId, item.outcome])),
    new Map([
      [occupied, "skipped"],
      [missing, "skipped"],
      [edit, "wouldRevert"],
    ]),
  );
  const result = await run(ids, true);
  const skipped = new Map(
    (await batch(result.batchId, "skipped")).map((log) => [
      log.id,
      log.fields[0],
    ]),
  );
  assert.equal(skipped.get(occupied).reason, "原 ID 已被占用");
  assert.equal(skipped.get(occupied).blockedBy.auditId, newSong);
  assert.equal(skipped.get(missing).reason, "原歌曲已不存在");
  assert.deepEqual(skipped.get(missing).references, ["s_missing"]);
  assert.equal((await song("s_reused")).title, "占用原 ID 的新歌");
  assert.equal((await song("s_edit")).note, "原备注");
  assert.deepEqual((await library()).videos, []);
  assert.deepEqual(
    (await batch(result.batchId, "applied")).map((log) => log.id),
    [edit],
  );
});

test("收藏和资源偏好会阻挡删除或换歌，同条日志的备注仍可撤回", async (t) => {
  const { call, change, run, batch, library } = await setup(t);
  const favorite = await change(
    "song.create",
    "s_starred",
    { title: "收藏" },
    "A",
  );
  await call("POST", "/favorites", { itemId: "s_starred", enabled: true }, "C");
  await change("song.create", "s_old", { title: "旧歌" });
  await change("song.create", "s_new", { title: "新歌" });
  await change("video.create", "v_pick", { ...videoData, songId: "s_old" });
  const moved = await change(
    "video.update",
    "v_pick",
    { songId: "s_new", note: "误填" },
    "A",
  );
  await call(
    "POST",
    "/resource-preferences",
    { songId: "s_new", videoId: "v_pick" },
    "C",
  );
  const kept = await run([favorite, moved], true);
  assert.deepEqual(
    (await batch(kept.batchId, "skipped")).map((i) => [
      i.id,
      i.fields[0].field,
    ]),
    [
      [moved, "songId"],
      [favorite, "record"],
    ],
  );
  const [video] = (await library()).videos;
  assert.deepEqual([video.songId, video.note], ["s_new", ""]);
  assert.deepEqual(await call("GET", "/resource-preferences", undefined, "C"), {
    s_new: "v_pick",
  });
  assert.deepEqual(await call("GET", "/favorites", undefined, "C"), [
    "s_starred",
  ]);
  await call(
    "POST",
    "/resource-preferences",
    { songId: "s_new", videoId: null },
    "C",
  );
  const done = await run([moved], true);
  assert.equal((await library()).videos[0].songId, "s_old");
  assert.equal((await batch(done.batchId, "applied"))[0].revertStatus, "full");
});

test("恢复导入歌曲保留外部编号，冲突的占用者可在同批撤回", async (t) => {
  const { change, run, song, batch, call } = await setup(t);
  const externalRef = "llfans:version:173";
  await change("song.create", "s_import", { title: "导入歌", externalRef });
  const deletion = await change("song.delete", "s_import");
  const occupant = await change("song.create", "s_new", {
    title: "新记录",
    externalRef,
  });
  const kept = await run([deletion], true);
  assert.deepEqual(
    (await batch(kept.batchId, "skipped"))[0].fields[0].references,
    ["s_new"],
  );
  await run([deletion, occupant], true);
  assert.equal((await song("s_import")).title, "导入歌");
  assert.equal(await song("s_new"), undefined);
  await change("song.delete", "s_import");
  const [entry] = await call("GET", "/audit?entity=song&id=s_import");
  assert.equal(entry.before.externalRef, externalRef);
});

test("改动相抵也留反向日志，两个管理员同时撤同一段历史只记一次成功", async (t) => {
  const { change, run, audit, batch, song, actors } = await setup(t);
  await change("song.create", "s_net", { title: "原名" });
  const first = await change("song.update", "s_net", { title: "暂名" }, "A");
  const last = await change("song.update", "s_net", { title: "原名" }, "B");
  const results = await Promise.all([
    run([first, last], true),
    run([last, first], true, "admin2"),
  ]);
  assert.equal((await song("s_net")).title, "原名");
  const inverse = (await audit({ entityId: "s_net", action: "revert" })).items;
  assert.deepEqual(
    inverse.map((i) => [i.before.title, i.after.title]),
    [["原名", "原名"]],
  );
  for (const result of results) {
    const previous = result.batchId !== inverse[0].revertBatchId;
    assert.deepEqual(
      (
        await batch(result.batchId, previous ? "alreadyReverted" : "applied")
      ).map((i) => i.id),
      [last, first],
    );
    const info = (await audit({ batchId: result.batchId })).batch;
    assert.ok([actors.admin, actors.admin2].includes(info.actor));
  }
});

test("同批撤掉重建和重新挂歌，资源重新指向用原 ID 恢复的歌曲", async (t) => {
  const { change, run, library, batch } = await setup(t);
  await change("song.create", "s_reused", { title: "原歌" });
  await change("video.create", "v_take", { ...videoData, songId: "s_reused" });
  const detached = await change("video.update", "v_take", { songId: null });
  const removed = await change("song.delete", "s_reused");
  const recreated = await change("song.create", "s_reused", { title: "新歌" });
  const reattached = await change("video.update", "v_take", {
    songId: "s_reused",
  });
  const result = await run([detached, removed, recreated, reattached], true);
  const doc = await library();
  assert.equal(doc.songs[0].title, "原歌");
  assert.equal(doc.videos[0].songId, "s_reused");
  assert.deepEqual(await batch(result.batchId, "skipped"), []);
});

test("旧快照中已经停用的字段可按批次查到，同批曲名照常撤回", async (t) => {
  const { db, change, run, song, batch } = await setup(t);
  const id = "s_history";
  await change("song.create", id, { title: "原名" });
  const log = await change("song.update", id, { title: "改名" });
  await db.query(
    "UPDATE audit_log SET before=before||$2::jsonb, after=after||$3::jsonb WHERE id=$1",
    [
      log,
      JSON.stringify({ formerName: null, formerGroup: "旧组合" }),
      JSON.stringify({ formerName: "旧名", formerGroup: null }),
    ],
  );
  for (const apply of [false, true]) {
    const result = await run([log], apply);
    const [item] = result.items;
    assert.equal(item.outcome, "partial");
    for (const name of ["formerName", "formerGroup"]) {
      const field = item.fields.find((f) => f.field === name);
      assert.equal(field.outcome, "skipped");
      assert.ok(field.reason.includes(name));
    }
    const title = item.fields.find((field) => field.field === "title");
    assert.equal(title.outcome, apply ? "applied" : "wouldRevert");
    assert.equal(title.target, "原名");
    assert.equal((await song(id)).title, apply ? "原名" : "改名");
    if (apply) {
      const [skipped] = await batch(result.batchId, "skipped");
      assert.deepEqual(skipped.fields.map((f) => f.field).sort(), [
        "formerGroup",
        "formerName",
      ]);
    }
  }
});
