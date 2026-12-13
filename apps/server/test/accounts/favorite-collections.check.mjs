import test from "node:test";
import assert from "node:assert/strict";
import {
  changeFavoriteCollections,
  setFavoritesBatch,
} from "../../dist/modules/favorites/service.js";

test("invalid collection requests cannot begin database work", async () => {
  const pool = {
      connect() {
        throw Error("Unexpected database access");
      },
    },
    collectionId = "11111111-1111-4111-8111-111111111111";
  for (const input of [
    null,
    { action: "unknown" },
    { action: "create", collectionId, name: " " },
    { action: "create", collectionId, name: "x".repeat(41) },
    { action: "create", collectionId, name: "bad\nname" },
    {
      action: "membership",
      itemIds: [],
      collectionIds: ["default"],
      mode: "replace",
    },
    {
      action: "membership",
      itemIds: ["song"],
      collectionIds: ["another-account"],
      mode: "replace",
    },
    {
      action: "membership",
      itemIds: ["song"],
      collectionIds: ["default"],
      mode: "all",
    },
    { action: "move", itemIds: ["song"], collectionId: "invalid" },
  ])
    await assert.rejects(
      changeFavoriteCollections(pool, "owner", input),
      (error) => error.status === 400,
    );
  await assert.rejects(
    setFavoritesBatch(pool, "owner", ["song"], "true"),
    (error) => error.status === 400,
  );
  for (const input of [
    {
      action: "reorder",
      collectionId,
      itemIds: ["a", "a"],
      baseItemIds: ["a", "b"],
    },
    { action: "reorder", collectionId, itemIds: ["a"] },
  ])
    await assert.rejects(
      changeFavoriteCollections(pool, "owner", input),
      (error) => error.status === 400,
    );
});
