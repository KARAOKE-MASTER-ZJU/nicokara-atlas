import {readdirSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

// Only source directories are searched: outputs/ can contain entire old checkouts.
const manualChecks = new Map([
  ['server/tests/integration.check.mjs', 'Dedicated PostgreSQL integration database'],
  ['tests/integration/local-start.check.mjs', 'npm run test:local'],
  ['tests/browser/ktv-browser.check.mjs', 'npm run test:browser'],
  ['tests/unit/browser-reliability.check.mjs', 'Historical Supabase browser scenario'],
  ['scripts/metadata/fuji-output.check.mjs', 'Locally collected historical metadata output'],
  ['scripts/metadata/fuji-original-credits.check.mjs', 'Locally collected historical metadata output'],
]);
function discover(directory) {
  return readdirSync(directory, {withFileTypes:true}).flatMap(entry => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'legacy' ? [] : discover(file);
    return entry.name.endsWith('.check.mjs') && !manualChecks.has(file) ? [file] : [];
  });
}
const files = ['scripts', 'server', 'worker', 'tests'].flatMap(discover).sort();
for (const file of files) {
  if (!/from ['"]node:test['"]/.test(readFileSync(file, 'utf8'))) {
    throw new Error(`Classify standalone check before running it automatically: ${file}`);
  }
}
console.log(`Running ${files.length} offline test files from source directories.`);
if (process.argv.includes('--list')) console.log(files.join('\n'));
else {
  const result = spawnSync(process.execPath, ['--test', '--test-timeout=30000', ...files], {stdio:'inherit'});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
