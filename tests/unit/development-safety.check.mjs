import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRuntimeConfig } from "../../apps/web/src/services/api/runtime-config.ts";
test("a static Vite build defaults to the isolated runtime configuration", () => {
  const settings = parseRuntimeConfig(
    JSON.parse(readFileSync("apps/web/public/src/runtime-config.json", "utf8")),
  );
  assert.deepEqual(settings, { mode: "isolated", apiBase: "/api" });
});
