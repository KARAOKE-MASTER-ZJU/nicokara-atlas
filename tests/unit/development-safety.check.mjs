import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseRuntimeConfig } from "../../apps/web/src/services/api/runtime-config.ts";
test("a static Vite build defaults to the isolated runtime configuration", () => {
  const settings = parseRuntimeConfig(
    JSON.parse(readFileSync("apps/web/public/src/runtime-config.json", "utf8")),
  );
  assert.deepEqual(settings, { mode: "isolated", apiBase: "/api" });
});
test("database test guard ignores production variables and rejects remote or non-test databases", () => {
  for (const value of [
    "",
    "postgresql://localhost/production",
    "postgresql://example.test/atlas_test",
    "postgresql://localhost/atlas_test?host=example.test",
  ]) {
    const result = spawnSync(
      process.execPath,
      ["tests/helpers/test-database-env.mjs"],
      {
        env: {
          ...process.env,
          DATABASE_URL: "postgresql://example.test/production",
          ATLAS_TEST_DATABASE_URL: value,
        },
        encoding: "utf8",
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ATLAS_TEST_DATABASE_URL|loopback atlas_test/);
  }
  const result = spawnSync(
    process.execPath,
    ["tests/helpers/test-database-env.mjs"],
    {
      env: {
        ...process.env,
        ATLAS_TEST_DATABASE_URL: "postgresql://127.0.0.1/atlas_test",
      },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
});
