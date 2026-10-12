import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const modulePath = process.env.NICOKARA_PLAYWRIGHT_MODULE || 'playwright';
const {chromium} = require(modulePath);
const url = process.argv[2] || 'https://47.114.43.254';
const browser = await chromium.launch({headless: true, channel: process.env.NICOKARA_BROWSER_CHANNEL || undefined});
try {
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
    const errors = [];
    const supabaseRequests = [];
    page.on('request', request => { if (request.url().includes('.supabase.co')) supabaseRequests.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    // Only read the production site and database during verification.
    await page.route('**/*.supabase.co/**', async route => {
        if (!['GET', 'OPTIONS'].includes(route.request().method())) throw new Error('Unexpected cloud write during online verification');
        await route.continue();
    });
    const response = await page.goto(url, {waitUntil: 'networkidle', timeout: 45000});
    assert.equal(response.status(), 200);
    await page.waitForFunction(() => document.querySelector('.sync-status')?.dataset.state === 'synced', {timeout: 30000});
    assert.equal(await page.locator('[data-backup]').count(), 1);
    assert.deepEqual(errors, []);
    const report = {
        url, checkedAt: new Date().toISOString(), title: await page.title(),
        cloudStatus: await page.locator('.sync-status').innerText(),
        library: (await page.locator('.results-toolbar').innerText()).split('\n')[0],
        backupAvailable: true, pageErrors: errors, supabaseRequests: supabaseRequests.length,
    };
    await fs.mkdir('outputs', {recursive: true});
    await page.screenshot({path: 'outputs/online-verification.png'});
    await fs.writeFile('outputs/online-verification.json', JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
} finally { await browser.close(); }
