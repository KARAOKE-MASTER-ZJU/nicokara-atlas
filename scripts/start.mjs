import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import {localUpstream} from './dev/local-config.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const result = spawnSync(process.execPath, ['scripts/build.mjs'], {cwd: root, stdio: 'inherit'});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
let alreadyRunning = false;
let health;
try {
  const response = await fetch('http://127.0.0.1:8787/api/health', {signal: AbortSignal.timeout(1500)});
  health=await response.json();
  alreadyRunning = health.service === 'nicokara-atlas';
} catch { /* No local server yet. */ }
if(alreadyRunning&&(health.localMode!==(localUpstream?'proxy':'isolated')||health.apiOrigin!==localUpstream))
  throw new Error('An older local server or different API configuration is already using port 8787. Stop that server, then run npm start again.');
if (alreadyRunning) console.log('Local service already running: http://127.0.0.1:8787');
else await import('./local-server.mjs');
