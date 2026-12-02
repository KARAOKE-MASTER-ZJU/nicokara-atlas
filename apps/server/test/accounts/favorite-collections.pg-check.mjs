import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createPool } from "../../dist/infra/db/database.js";
import { favoriteCollectionSchema } from "../../dist/domains/favorites/repository.js";
import {
  listFavoriteCollections,
  changeFavoriteCollections,
  setDefaultFavorites,
} from "../../dist/domains/favorites/service.js";

// An explicitly supplied in-memory PostgreSQL engine, or the guarded local test DB.
let pool, close;
if (process.env.ATLAS_PGLITE_MODULE) {
  const { PGlite } = await import(
      pathToFileURL(process.env.ATLAS_PGLITE_MODULE).href
    ),
    db = new PGlite();
  const query = (sql, args) =>
    args
      ? db.query(sql, args)
      : db.exec(sql).then((results) => results[0] || { rows: [] });
  pool = { query, connect: async () => ({ query, release() {} }) };
  close = () => db.close();
} else {
  await import("../../../../tests/helpers/test-database-env.mjs");
  pool = createPool();
  close = () => pool.end();
}
const client = await pool.connect(),
  temporary = {
    query: (...args) => client.query(...args),
    connect: async () => ({
      query: (...args) => client.query(...args),
      release() {},
    }),
  };
try {
  await client.query(
    "CREATE TEMP TABLE profiles(id uuid PRIMARY KEY);CREATE TEMP TABLE user_favorites(profile_id uuid,item_id text,created_at timestamptz DEFAULT now(),PRIMARY KEY(profile_id,item_id));",
  );
  await client.query(
    favoriteCollectionSchema.replace(
      "CREATE TABLE IF NOT EXISTS",
      "CREATE TEMP TABLE",
    ),
  );
  const alice = randomUUID(),
    bob = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  await client.query("INSERT INTO profiles VALUES($1),($2)", [alice, bob]);
  await client.query(
    "INSERT INTO user_favorites(profile_id,item_id,created_at) VALUES($1,'old-a','2020-01-01'),($1,'old-b','2020-01-02'),($2,'bob-song','2020-01-01')",
    [alice, bob],
  );
  let state = await listFavoriteCollections(temporary, alice);
  assert.deepEqual(state.collections, [
    { id: "default", name: "默认收藏夹", itemIds: ["old-a", "old-b"] },
  ]);
  assert.deepEqual(
    (await listFavoriteCollections(temporary, alice)).collections,
    state.collections,
  );
  await changeFavoriteCollections(temporary, alice, {
    action: "create",
    collectionId: a,
    name: "练歌",
  });
  await changeFavoriteCollections(temporary, alice, {
    action: "create",
    collectionId: b,
    name: "演出",
  });
  await changeFavoriteCollections(temporary, alice, {
    action: "membership",
    itemIds: ["old-a"],
    collectionIds: [a, b],
    mode: "replace",
  });
  state = await listFavoriteCollections(temporary, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === "default").itemIds,
    ["old-b"],
  );
  assert(
    state.collections
      .filter((collection) => [a, b].includes(collection.id))
      .every((collection) => collection.itemIds.includes("old-a")),
  );
  await changeFavoriteCollections(temporary, alice, {
    action: "membership",
    itemIds: ["song-c", "song-d"],
    collectionIds: [a],
    mode: "add",
  });
  await changeFavoriteCollections(temporary, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["song-d"],
    beforeItemId: "old-a",
  });
  state = await listFavoriteCollections(temporary, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    ["song-d", "old-a", "song-c"],
  );
  await changeFavoriteCollections(temporary, alice, {
    action: "move",
    collectionId: a,
    itemIds: ["song-d"],
    beforeItemId: "old-a",
  });
  assert.deepEqual(
    (await listFavoriteCollections(temporary, alice)).collections,
    state.collections,
    "replayed moves are idempotent",
  );
  const baseItemIds = ["song-d", "old-a", "song-c"],
    itemIds = ["old-a", "song-c", "song-d"];
  const reorder = { action: "reorder", collectionId: a, baseItemIds, itemIds };
  await changeFavoriteCollections(temporary, alice, reorder);
  await changeFavoriteCollections(temporary, alice, reorder);
  state = await listFavoriteCollections(temporary, alice);
  assert.deepEqual(
    state.collections.find((collection) => collection.id === a).itemIds,
    itemIds,
  );
  assert.deepEqual(
    state.collections.find((collection) => collection.id === b).itemIds,
    ["old-a"],
  );
  await assert.rejects(
    changeFavoriteCollections(temporary, alice, {
      ...reorder,
      itemIds: baseItemIds,
    }),
    (error) => error.status === 409,
  );
  await assert.rejects(
    changeFavoriteCollections(temporary, bob, reorder),
    /合集不存在/,
  );
  await changeFavoriteCollections(temporary, alice, {
    action: "remove",
    collectionId: a,
    itemIds: ["old-a"],
  });
  assert(
    (await listFavoriteCollections(temporary, alice)).favorites.includes(
      "old-a",
    ),
    "other collection preserves the favorite",
  );
  await setDefaultFavorites(temporary, alice, ["legacy-new"], true);
  state = await listFavoriteCollections(temporary, alice);
  assert(state.collections[0].itemIds.includes("legacy-new"));
  await setDefaultFavorites(temporary, alice, ["old-a"], false);
  assert(
    !(await listFavoriteCollections(temporary, alice)).favorites.includes(
      "old-a",
    ),
  );
  await assert.rejects(
    changeFavoriteCollections(temporary, bob, {
      action: "membership",
      itemIds: ["private"],
      collectionIds: [a],
      mode: "replace",
    }),
    /合集不存在/,
  );
  assert.deepEqual((await listFavoriteCollections(temporary, bob)).favorites, [
    "bob-song",
  ]);
  await assert.rejects(
    changeFavoriteCollections(temporary, alice, {
      action: "move",
      collectionId: a,
      itemIds: ["missing"],
      beforeItemId: null,
    }),
    /内容已变化/,
  );
  await assert.rejects(
    changeFavoriteCollections(temporary, alice, {
      action: "create",
      collectionId: randomUUID(),
      name: "练歌",
    }),
    /同名/,
  );
  await changeFavoriteCollections(temporary, alice, {
    action: "delete",
    collectionId: a,
  });
  state = await listFavoriteCollections(temporary, alice);
  assert(state.collections[0].itemIds.includes("song-c"));
  assert(state.collections[0].itemIds.includes("song-d"));
  const databaseFavorites = (
    await client.query(
      "SELECT item_id FROM user_favorites WHERE profile_id=$1",
      [alice],
    )
  ).rows
    .map((row) => row.item_id)
    .sort();
  assert.deepEqual(databaseFavorites, [...state.favorites].sort());
  console.log(
    "Favorite collection SQL: legacy migration, multiple memberships, independent/idempotent ordering, removal, legacy writes, account isolation and preservation passed.",
  );
} finally {
  client.release();
  await close();
}
