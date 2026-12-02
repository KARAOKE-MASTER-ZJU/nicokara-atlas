import test from "node:test";
import assert from "node:assert/strict";
import { changedFiles, isDocumentationOnly } from "./ci-scope.ts";

test("only explicitly allowed prose can skip full checks", () => {
  assert.equal(
    isDocumentationOnly(["README.md", "DEVELOP.md", "docs/guide.md"]),
    true,
  );
  for (const file of [
    "AGENTS.md",
    "server/KTV.md",
    ".github/workflows/checks.yml",
    "docs/runtime.json",
    "scripts/build.ts",
  ]) {
    assert.equal(isDocumentationOnly(["README.md", file]), false, file);
  }
  assert.equal(isDocumentationOnly([]), false);
});

test("PR scope includes the whole branch and both sides of renames", () => {
  let args;
  const files = changedFiles(
    { pull_request: { base: { sha: "base" }, head: { sha: "head" } } },
    "pull_request",
    (input) => {
      args = input;
      return "server/code.mjs\0docs/code.md\0";
    },
  );
  assert.deepEqual(args, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "base...head",
  ]);
  assert.equal(isDocumentationOnly(files), false);
});

test("manual runs, new branches and unavailable history require full checks", () => {
  assert.equal(changedFiles({}, "workflow_dispatch"), null);
  assert.equal(changedFiles({ before: "000000", after: "head" }, "push"), null);
  assert.equal(
    changedFiles({ before: "base", after: "head" }, "push", () => {
      throw Error("missing");
    }),
    null,
  );
  assert.deepEqual(
    changedFiles({ before: "base", after: "head" }, "push", (args) => {
      assert.equal(args.at(-1), "base..head");
      return "README.md\0";
    }),
    ["README.md"],
  );
});
