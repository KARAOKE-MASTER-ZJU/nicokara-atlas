import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const files = JSON.parse(readFileSync("ops/ecs/release-files.json", "utf8"));
const builtServer = () => {
  const root = "apps/server/dist";
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const source = path
        .join(entry.parentPath, entry.name)
        .split(path.sep)
        .join("/");
      return { source, releasePath: source.replace(root, "server/dist") };
    });
};

test("ECS projection keeps operational entrypoints and their imports without publishing tests", () => {
  const included = new Set(files.map((entry) => entry.releasePath));
  assert.equal(included.size, files.length);
  for (const required of [
    "server/index.mjs",
    "server/backup.mjs",
    "server/restore-check.mjs",
    "server/vocal-worker.mjs",
    "server/schedule-worker.mjs",
    "server/schema.sql",
    "scripts/vocal-detect/try_panns.py",
  ])
    assert.ok(included.has(required), required);
  const compiled = builtServer();
  for (const { entrypoint } of files.filter((entry) => entry.entrypoint))
    assert.ok(
      compiled.some((file) => file.releasePath === entrypoint),
      entrypoint,
    );
  const runtime = new Map(
    [...files.filter((entry) => entry.source), ...compiled].map((entry) => [
      entry.releasePath,
      entry.source,
    ]),
  );
  for (const [projected, source] of runtime) {
    assert.ok(
      !/(?:\.check|\.pg-check|\.integration)\.mjs$|\.md$|\/legacy\/|\/reviews\//.test(
        projected,
      ),
      projected,
    );
    assert.ok(existsSync(source), source);
    if (!/\.(?:js|mjs)$/.test(projected)) continue;
    const syntax = ts.createSourceFile(
      source,
      readFileSync(source, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const validate = (specifier) => {
      if (!specifier.startsWith(".") && !specifier.startsWith("#")) return;
      const resolved = specifier.startsWith("#")
        ? specifier
        : path.posix.normalize(
            path.posix.join(path.posix.dirname(projected), specifier),
          );
      assert.ok(
        runtime.has(resolved) ||
          (resolved.startsWith("dist/") && existsSync(resolved)),
        projected + " needs " + resolved,
      );
    };
    const visit = (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        validate(node.moduleSpecifier.text);
      if (
        ts.isNewExpression(node) &&
        node.expression.getText(syntax) === "URL" &&
        node.arguments?.length === 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[1].getText(syntax) === "import.meta.url"
      ) {
        const relative = node.arguments[0].text,
          resolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(source), relative),
          );
        if (existsSync(resolved) && statSync(resolved).isFile())
          validate(relative);
      }
      ts.forEachChild(node, visit);
    };
    visit(syntax);
  }
});
