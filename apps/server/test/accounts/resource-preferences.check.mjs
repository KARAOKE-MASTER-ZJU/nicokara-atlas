import test from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "../../../../tests/helpers/server-api.mjs";

test("preferences endpoint requires authentication and rejects cross-site writes", async () => {
  const api = createTestApp({ query: async () => ({ rows: [] }) });
  assert.equal(
    (await api.inject({ url: "https://atlas.test/api/resource-preferences" }))
      .statusCode,
    401,
  );
  assert.equal(
    (
      await api.inject({
        url: "https://atlas.test/api/resource-preferences",
        method: "POST",
        headers: {
          host: "atlas.test",
          "x-forwarded-proto": "https",
          Origin: "https://other.test",
          "Content-Type": "application/json",
        },
        payload: "{}",
      })
    ).statusCode,
    403,
  );
});
