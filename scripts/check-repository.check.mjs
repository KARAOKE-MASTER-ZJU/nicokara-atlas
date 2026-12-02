import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRepository, checkOptions } from "./check-repository.mjs";

const cli = fileURLToPath(new URL("./check-repository.mjs", import.meta.url));
// Assemble the synthetic token so this test's source is safe to commit.
const syntheticToken = "ghp_" + "a".repeat(36);
function fixture(operation) {
  const root = path.resolve(tmpdir()),
    cwd = mkdtempSync(path.join(root, "atlas-repository-test-"));
  assert.ok(path.resolve(cwd).startsWith(root + path.sep));
  const git = (args) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=" + path.join(cwd, ".git/no-hooks"),
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
    ).trim();
  const write = (file, body) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), body);
  };
  const scan = (options) => checkRepository({ cwd, ...options });
  const run = (args) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  try {
    git(["init", "--quiet", "--template="]);
    git(["config", "user.name", "Repository Test"]);
    git(["config", "user.email", "repository-test@example.invalid"]);
    git(["config", "core.autocrlf", "false"]);
    return operation({ cwd, git, write, scan, run });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("default scan rejects a staged secret hidden by a clean or deleted worktree file", () =>
  fixture(({ cwd, git, write, scan, run }) => {
    write("含空格 file.txt", syntheticToken);
    git(["add", "."]);
    write("含空格 file.txt", "clean");
    assert.deepEqual(scan({ staged: false }).errors, []);
    assert.ok(
      scan().errors.some((error) =>
        error.includes("index 含空格 file.txt:1: possible access token"),
      ),
    );
    const result = run([]);
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes(syntheticToken));
    unlinkSync(path.join(cwd, "含空格 file.txt"));
    assert.ok(
      scan().errors.some((error) => error.includes("index 含空格 file.txt")),
    );
  }));

test("staged and worktree checks remain independent, and staged deletions are supported", () =>
  fixture(({ git, write, scan }) => {
    write("file.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "baseline"]);
    write("file.txt", syntheticToken);
    assert.deepEqual(scan({ worktree: false }).errors, []);
    assert.ok(
      scan().errors.some((error) => error.includes("worktree file.txt")),
    );
    git(["rm", "-f", "file.txt"]);
    assert.deepEqual(scan().errors, []);
  }));

test("private JSON fields are checked in the index, not just the worktree", () =>
  fixture(({ git, write, scan }) => {
    write(
      "apps/web/data/imported-data.json",
      JSON.stringify({ profiles: [{ id: "synthetic" }] }),
    );
    git(["add", "."]);
    write("apps/web/data/imported-data.json", "{}");
    assert.ok(
      scan().errors.some((error) =>
        error.includes(
          "index apps/web/data/imported-data.json: unexpected private-data field profiles",
        ),
      ),
    );
  }));

test("range scan catches a secret and private artifact removed by a later commit", () =>
  fixture(({ git, write, scan, run }) => {
    write("file.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "baseline"]);
    const base = git(["rev-parse", "HEAD"]);
    write("file.txt", syntheticToken);
    write(".env", "synthetic configuration");
    write(".pnpm-store/v11/cache", "synthetic store");
    git(["add", "."]);
    git(["commit", "-qm", "introduced"]);
    const bad = git(["rev-parse", "HEAD"]);
    write("file.txt", "clean");
    git(["rm", ".env", ".pnpm-store/v11/cache"]);
    git(["add", "."]);
    git(["commit", "-qm", "removed"]);
    assert.deepEqual(scan().errors, []);
    const result = scan({
      worktree: false,
      staged: false,
      range: `${base}..HEAD`,
    });
    assert.equal(result.commits, 2);
    assert.ok(
      result.errors.some((error) =>
        error.includes(
          `commit ${bad.slice(0, 12)} file.txt:1: possible access token`,
        ),
      ),
    );
    assert.ok(
      result.errors.some((error) =>
        error.includes(".env: local/private artifact"),
      ),
    );
    assert.ok(
      result.errors.some((error) =>
        error.includes(".pnpm-store/v11/cache: local/private artifact"),
      ),
    );
    assert.equal(run(["--range", `${base}..HEAD`]).status, 1);
    assert.equal(run(["--range", "missing-ref..HEAD"]).status, 1);
  }));

test("history includes merged side branches and the root commit", () =>
  fixture(({ git, write, scan }) => {
    write("root.txt", syntheticToken);
    git(["add", "."]);
    git(["commit", "-qm", "root"]);
    const root = git(["rev-parse", "HEAD"]);
    write("root.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "clean"]);
    git(["branch", "base"]);
    git(["checkout", "-qb", "side"]);
    write("side.txt", syntheticToken);
    git(["add", "."]);
    git(["commit", "-qm", "side"]);
    const side = git(["rev-parse", "HEAD"]);
    write("side.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "side clean"]);
    git(["checkout", "base"]);
    git(["merge", "--no-ff", "-qm", "merge", "side"]);
    const result = scan({ worktree: false, staged: false, allHistory: true });
    for (const id of [root, side])
      assert.ok(
        result.errors.some((error) =>
          error.includes(`commit ${id.slice(0, 12)}`),
        ),
      );
  }));

test("clean histories pass and an unresolved index fails closed", () =>
  fixture(({ git, write, scan }) => {
    write("file.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "root"]);
    const base = git(["rev-parse", "HEAD"]);
    git(["checkout", "-qb", "other"]);
    write("file.txt", "other");
    git(["add", "."]);
    git(["commit", "-qm", "other"]);
    git(["checkout", "-qb", "base", base]);
    write("file.txt", "base");
    git(["add", "."]);
    git(["commit", "-qm", "base"]);
    assert.deepEqual(scan({ allHistory: true }).errors, []);
    assert.throws(() => git(["merge", "other"]));
    assert.ok(
      scan().errors.some((error) => error.includes("unresolved merge")),
    );
  }));

test("shallow history cannot silently pass a range scan", () =>
  fixture(({ cwd, git, write, scan }) => {
    write("file.txt", "clean");
    git(["add", "."]);
    git(["commit", "-qm", "root"]);
    const head = git(["rev-parse", "HEAD"]);
    writeFileSync(path.join(cwd, ".git/shallow"), head + "\n");
    assert.throws(
      () => scan({ range: `${head}..HEAD` }),
      /complete Git history/,
    );
  }));

test("CI chooses the event range and scans all history for new branches and manual runs", () =>
  fixture(({ cwd, write }) => {
    const eventPath = path.join(cwd, "event.json");
    write("event.json", JSON.stringify({ before: "base", after: "head" }));
    assert.deepEqual(
      checkOptions(["--ci"], {
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: "push",
      }),
      { range: "base..head" },
    );
    write(
      "event.json",
      JSON.stringify({
        pull_request: { base: { sha: "base" }, head: { sha: "head" } },
      }),
    );
    assert.deepEqual(
      checkOptions(["--ci"], {
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: "pull_request",
      }),
      { range: "base..head" },
    );
    write(
      "event.json",
      JSON.stringify({ before: "0".repeat(40), after: "head" }),
    );
    assert.deepEqual(
      checkOptions(["--ci"], {
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: "push",
      }),
      { allHistory: true, head: "head" },
    );
    write("event.json", "{}");
    assert.deepEqual(
      checkOptions(["--ci"], {
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: "workflow_dispatch",
      }),
      { allHistory: true, head: "HEAD" },
    );
    assert.throws(() => checkOptions(["--range"]), /Usage/);
  }));
