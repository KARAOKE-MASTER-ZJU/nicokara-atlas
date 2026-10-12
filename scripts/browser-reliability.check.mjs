import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const playwrightModule = process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright';
const {chromium} = require(playwrightModule);
const browser = await chromium.launch({headless: true, channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try {
  const live = await browser.newPage();
  const liveErrors = [];
  live.on('pageerror', error => liveErrors.push(error.message));
  // The live check only reads production data. All editing checks below intercept every Supabase request.
  await live.route('**/*.supabase.co/**', async route => {
    if (route.request().method() !== 'GET') throw new Error('Unexpected live cloud write');
    await route.continue();
  });
  await live.goto('http://127.0.0.1:8787', {waitUntil: 'networkidle'});
  await live.waitForFunction(() => document.querySelector('.sync-status')?.dataset.state !== 'connecting', {timeout: 25000});
  console.log('Live page:', await live.locator('.sync-status').innerText(), await live.locator('.results-toolbar').innerText());
  assert.deepEqual(liveErrors, []);
  await live.close();

  const context = await browser.newContext();
  const page = await context.newPage();
  let library = JSON.parse(await fs.readFile(new URL('../tests/fixtures/published-library.json', import.meta.url), 'utf8'));
  let version = '2026-10-06T01:00:00.000000+00:00';
  let failures = false, writes = 0;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*.supabase.co/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.endsWith('/library_state')) return route.fulfill({status: 200, json: []});
    if (request.method() === 'GET') return route.fulfill({status: 200, json: [{data: library, updated_at: version}]});
    if (request.method() !== 'PATCH') throw new Error('Unexpected insert in existing-library browser test');
    writes++;
    if (failures) return route.fulfill({status: 503, json: {message: 'test offline'}});
    if (url.searchParams.get('updated_at') !== 'eq.' + version) return route.fulfill({status: 200, json: []});
    const body = request.postDataJSON(); library = body.data; version = body.updated_at;
    return route.fulfill({status: 200, json: [{data: library, updated_at: version}]});
  });
  await page.goto('http://127.0.0.1:8787', {waitUntil: 'networkidle'});
  await page.locator('.sync-status[data-state="synced"]').waitFor();
  const originalNote = library.tracks[0].note;
  async function editNote(note) {
    await page.locator('[data-edit-mode]').click();
    await page.locator('[data-toggle-all-notes]').click();
    await page.locator('[data-track-note]').first().fill(note);
  }
  await editNote('cancelled browser edit');
  await page.locator('[data-cancel-edit]').click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nicokara-library')).tracks[0].note), originalNote);
  assert.equal(writes, 0);

  failures = true;
  await editNote('saved browser edit');
  await page.locator('[data-save-edit]').click();
  await page.locator('.sync-status[data-state="error"]').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nicokara-library')).tracks[0].note), 'saved browser edit');
  await editNote('unsaved draft while retrying');
  failures = false;
  await page.locator('[data-sync-retry]').click();
  await page.locator('.sync-status[data-state="synced"]').waitFor();
  assert.equal(library.tracks[0].note, 'saved browser edit');
  await page.locator('[data-cancel-edit]').click();

  await editNote('local conflicting edit');
  library = structuredClone(library);
  library.tracks[0].note = 'remote winning edit';
  version = '2030-01-01T00:00:00.000000+00:00';
  await page.locator('[data-save-edit]').click();
  await page.locator('.sync-status[data-state="conflict"]').waitFor();
  assert.equal(library.tracks[0].note, 'remote winning edit');
  await page.locator('[data-sync-conflict]').click();
  await page.locator('[data-conflict-load]:enabled').waitFor();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('[data-conflict-backup]').click();
  const download = await downloadPromise;
  const backup = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
  assert.equal(backup.library.tracks[0].note, 'local conflicting edit');
  await page.locator('[data-conflict-load]').click();
  await page.locator('.sync-status[data-state="synced"]').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nicokara-library')).tracks[0].note), 'remote winning edit');

  await page.locator('[data-backup]').click();
  const broken = structuredClone(backup); broken.library.videos[0].songVersionId = 'missing';
  await page.locator('[data-backup-file]').setInputFiles({name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(broken))});
  await page.locator('[data-backup-preview]').filter({hasText: '无法恢复'}).waitFor();
  assert.equal(await page.locator('[data-backup-restore]').isDisabled(), true);
  await page.locator('[data-backup-file]').setInputFiles({name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))});
  await page.locator('[data-backup-restore]:enabled').waitFor();
  await page.locator('[data-backup-restore]').click();
  await page.locator('[data-backup-restore]').waitFor({state: 'detached'});
  await page.locator('.sync-status[data-state="synced"]').waitFor();
  assert.equal(library.tracks[0].note, 'local conflicting edit');
  const history = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('nicokara-atlas-history', 1);
    open.onsuccess = () => {
      const db = open.result, request = db.transaction('versions').objectStore('versions').getAll();
      request.onsuccess = () => {resolve(request.result.map(item => item.reason)); db.close();}; request.onerror = () => reject(request.error);
    };
  }));
  assert.ok(history.includes('JSON 恢复前自动备份'));
  assert.ok(history.includes('云端冲突处理前自动备份'));
  await page.reload({waitUntil: 'networkidle'});
  await page.locator('.sync-status[data-state="synced"]').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nicokara-library')).tracks[0].note), 'local conflicting edit');
  await page.locator('[data-admin-page]').click();
  await page.locator('#aPerformer').waitFor();
  await page.locator('#batchCsvFile').waitFor({state: 'attached'});
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({browserFlows: 'passed', checks: ['cancel edit', 'offline save and retry', 'unsaved draft exclusion', 'conflict protection', 'backup download', 'invalid backup rejection', 'JSON restore', 'automatic pre-restore backups', 'reload persistence', 'recording page'], writes, historyBackups: history.length, pageErrors: errors}));
  await context.close();
} finally { await browser.close(); }
