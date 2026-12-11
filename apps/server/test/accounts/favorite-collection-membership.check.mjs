import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  listFavoriteCollections,
  changeFavoriteCollections,
  setFavoritesBatch,
} from "../../dist/modules/favorites/service.js";
import { listFavoriteItems } from "../../dist/modules/favorites/repository.js";
import {
  openTestDatabase,
  seedSongs,
} from "../../../../tests/helpers/database.mjs";

test("collection memberships, ordering and favorites stay consistent for each account", async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.end());
  const alice = randomUUID(),
    bob = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  await db.query(
    "INSERT INTO profiles(id,username) VALUES($1,'alice'),($2,'bob')",
    [alice, bob],
  );
  await seedSongs(db, ["s_a", "s_b", "s_c", "s_d", "s_bob", "s_new"]);
  await setFavoritesBatch(db, alice, ["s_a", "s_b"], true);
  await setFavoritesBatch(db, bob, ["s_bob"], true);
  let state = await listFavoriteCollections(db, alice);
  assert.deepEqual(state.collections, [
    { id: "default", name: "默认收藏夹", itemIds: ["s_a", "s_b"] },
  ]);
  assert.deepEqual(
    (await listFavoriteCollections(db, alice)).collections,
    state.collections,
  );
  await changeFavoriteCollections(db, alice, {
    action: "create",
    collectionId: a,
    name: "练歌",
  });
  await changeFavoriteCollections(db, alice, {
    action: "create",
    collectionId: b,
    name: "演出",
  });
  await changeFavoriteCollections(db, alice, {
    action: "membership",
    itemIds: ["s_a"],
    collectionIds: [a, b],
    mode: "replace",
  });
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === "default").itemIds,
    ["s_b"],
  );
  assert(
    state.collections
      .filter((collection) => [a, b].includes(collection.id))
      .every((collection) => collection.itemIds.includes("s_a")),
  );
  await changeFavoriteCollections(db, alice, {
    action: "membership",
    itemIds: ["s_c", "s_d"],
    collectionIds: [a],
    mode: "add",
  });
  await changeFavoriteCollections(db, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["s_d"],
    beforeItemId: "s_a",
  });
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    ["s_d", "s_a", "s_c"],
  );
  await changeFavoriteCollections(db, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["s_d"],
    beforeItemId: "s_a",
  });
  assert.deepEqual(
    (await listFavoriteCollections(db, alice)).collections,
    state.collections,
    "replayed moves are idempotent",
  );
  const baseItemIds = ["s_d", "s_a", "s_c"],
    itemIds = ["s_a", "s_c", "s_d"];
  const reorder = { action: "reorder", collectionId: a, baseItemIds, itemIds };
  // 排序不能把仍在曲库里的成员删掉或换成别的歌。
  for (const wrong of [itemIds.slice(1), ["s_bob", ...itemIds.slice(1)]])
    await assert.rejects(
      changeFavoriteCollections(db, alice, { ...reorder, itemIds: wrong }),
      (error) => error.status === 400,
    );
  await changeFavoriteCollections(db, alice, reorder);
  await changeFavoriteCollections(db, alice, reorder);
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    itemIds,
  );
  assert.deepEqual(
    state.collections.find((collection) => collection.id === b).itemIds,
    ["s_a"],
  );
  await assert.rejects(
    changeFavoriteCollections(db, alice, {
      ...reorder,
      itemIds: baseItemIds,
    }),
    (error) => error.status === 409,
  );
  await assert.rejects(
    changeFavoriteCollections(db, bob, reorder),
    /合集不存在/,
  );
  await changeFavoriteCollections(db, alice, {
    action: "remove",
    collectionId: a,
    itemIds: ["s_a"],
  });
  assert(
    (await listFavoriteCollections(db, alice)).favorites.includes("s_a"),
    "other collection preserves the favorite",
  );
  await setFavoritesBatch(db, alice, ["s_new"], true);
  state = await listFavoriteCollections(db, alice);
  assert(state.collections[0].itemIds.includes("s_new"));
  await setFavoritesBatch(db, alice, ["s_a"], false);
  assert(!(await listFavoriteCollections(db, alice)).favorites.includes("s_a"));
  await assert.rejects(
    changeFavoriteCollections(db, bob, {
      action: "membership",
      itemIds: ["private"],
      collectionIds: [a],
      mode: "replace",
    }),
    /合集不存在/,
  );
  assert.deepEqual((await listFavoriteCollections(db, bob)).favorites, [
    "s_bob",
  ]);
  await assert.rejects(
    changeFavoriteCollections(db, alice, {
      action: "move",
      collectionId: a,
      itemIds: ["s_bob"],
      beforeItemId: null,
    }),
    /内容已变化/,
  );
  await assert.rejects(
    changeFavoriteCollections(db, alice, {
      action: "create",
      collectionId: randomUUID(),
      name: "练歌",
    }),
    /同名/,
  );
  await changeFavoriteCollections(db, alice, {
    action: "delete",
    collectionId: a,
  });
  state = await listFavoriteCollections(db, alice);
  assert(state.collections[0].itemIds.includes("s_c"));
  assert(state.collections[0].itemIds.includes("s_d"));
  const databaseFavorites = (await listFavoriteItems(db, alice)).toSorted();
  assert.deepEqual(databaseFavorites, [...state.favorites].sort());
});
