import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const parts = JSON.parse(readFileSync('config/browser-app.json', 'utf8'));
function discover(directory) {
  return readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const file = path.posix.join(directory, entry.name);
    return entry.isDirectory() ? entry.name === 'legacy' ? [] : discover(file) : [file];
  });
}

test('browser manifest includes every fragment exactly once in the established execution order', () => {
  const names = ['backup-data', 'library-changes', 'library-storage', 'library-history', 'sync-controller', 'import-review', 'state', 'favorite-collections', 'ktv-title', 'ktv', 'view', 'library', 'resource-move', 'batch-tags', 'interactions', 'recording', 'import-review-ui', 'collection-import', 'source-import', 'accounts', 'task-progress', 'vocal-jobs', 'resource-check', 'schedules', 'tools', 'manual-resource-import', 'resource-search', 'backup-ui', 'sync-ui', 'video-navigation', 'task-poller', 'bootstrap'];
  assert.deepEqual(parts.map(file => path.posix.basename(file, '.js')), names);
  assert.equal(new Set(parts).size, parts.length);
  assert.deepEqual([...parts].sort(), discover('src/app').filter(file => file.endsWith('.js')).sort());
  for (const file of parts) assert.match(file, /^src\/app\/[^/]+\/[^/]+\.js$/);
});

test('classic application is assembled without changing fragment contents or order', () => {
  const assembled = parts.map(file => '// ---- ' + path.posix.basename(file, '.js') + ' ----\n' + readFileSync(file, 'utf8')).join('\n');
  const generated = readFileSync('src/standalone.js', 'utf8');
  assert.equal(generated.slice(generated.indexOf('\n') + 1), assembled);
});

test('local imports and import-meta asset URLs resolve after module relocation', () => {
  const missing = [];
  const files = ['src', 'server', 'worker', 'shared', 'scripts', 'tests'].flatMap(discover).filter(file => /\.(?:js|mjs|ts)$/.test(file));
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const check = value => {
      if (!value.startsWith('.')) return;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), value.split(/[?#]/, 1)[0]));
      const optionalRootConfig = ['.env.local', '.env.server.local', '.env.test.local'].includes(target);
      const optionalBenchmark = file === 'scripts/diagnostics/benchmark-resource-scan.mjs' && target === 'server/resource-check-legacy.mjs';
      // Both static servers name the build output before CI has built it.
      const generatedFrontend = ['server/index.mjs', 'scripts/local-server.mjs'].includes(file) && target === 'dist/';
      if (!(optionalRootConfig || optionalBenchmark || generatedFrontend || existsSync(target))) missing.push(file + ' needs ' + target);
    };
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) check(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) check(node.arguments[0].text);
      if (ts.isNewExpression(node) && node.expression.getText(source) === 'URL' && node.arguments?.length === 2 && ts.isStringLiteral(node.arguments[0]) && node.arguments[1].getText(source) === 'import.meta.url') check(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(missing, []);
});
