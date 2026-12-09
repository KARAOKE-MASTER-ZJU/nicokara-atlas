import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  listFavoriteCollections,
  changeFavoriteCollections,
  setFavoritesBatch,
} from "../../dist/modules/favorites/service.js";
import { openTestDatabase } from "../../../../tests/helpers/database.mjs";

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
  await db.query(
    "INSERT INTO user_favorites(profile_id,item_id,created_at) VALUES($1,'old-a','2020-01-01'),($1,'old-b','2020-01-02'),($2,'bob-song','2020-01-01')",
    [alice, bob],
  );
  let state = await listFavoriteCollections(db, alice);
  assert.deepEqual(state.collections, [
    { id: "default", name: "默认收藏夹", itemIds: ["old-a", "old-b"] },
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
    itemIds: ["old-a"],
    collectionIds: [a, b],
    mode: "replace",
  });
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === "default").itemIds,
    ["old-b"],
  );
  assert(
    state.collections
      .filter((collection) => [a, b].includes(collection.id))
      .every((collection) => collection.itemIds.includes("old-a")),
  );
  await changeFavoriteCollections(db, alice, {
    action: "membership",
    itemIds: ["song-c", "song-d"],
    collectionIds: [a],
    mode: "add",
  });
  await changeFavoriteCollections(db, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["song-d"],
    beforeItemId: "old-a",
  });
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    ["song-d", "old-a", "song-c"],
  );
  await changeFavoriteCollections(db, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["song-d"],
    beforeItemId: "old-a",
  });
  assert.deepEqual(
    (await listFavoriteCollections(db, alice)).collections,
    state.collections,
    "replayed moves are idempotent",
  );
  const baseItemIds = ["song-d", "old-a", "song-c"],
    itemIds = ["old-a", "song-c", "song-d"];
  const reorder = { action: "reorder", collectionId: a, baseItemIds, itemIds };
  await changeFavoriteCollections(db, alice, reorder);
  await changeFavoriteCollections(db, alice, reorder);
  state = await listFavoriteCollections(db, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    itemIds,
  );
  assert.deepEqual(
    state.collections.find((collection) => collection.id === b).itemIds,
    ["old-a"],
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
    itemIds: ["old-a"],
  });
  assert(
    (await listFavoriteCollections(db, alice)).favorites.includes("old-a"),
    "other collection preserves the favorite",
  );
  await setFavoritesBatch(db, alice, ["legacy-new"], true);
  state = await listFavoriteCollections(db, alice);
  assert(state.collections[0].itemIds.includes("legacy-new"));
  await setFavoritesBatch(db, alice, ["old-a"], false);
  assert(
    !(await listFavoriteCollections(db, alice)).favorites.includes("old-a"),
  );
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
    "bob-song",
  ]);
  await assert.rejects(
    changeFavoriteCollections(db, alice, {
      action: "move",
      collectionId: a,
      itemIds: ["missing"],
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
  assert(state.collections[0].itemIds.includes("song-c"));
  assert(state.collections[0].itemIds.includes("song-d"));
  const databaseFavorites = (
    await db.query("SELECT item_id FROM user_favorites WHERE profile_id=$1", [
      alice,
    ])
  ).rows
    .map((row) => row.item_id)
    .sort();
  assert.deepEqual(databaseFavorites, [...state.favorites].sort());
});
