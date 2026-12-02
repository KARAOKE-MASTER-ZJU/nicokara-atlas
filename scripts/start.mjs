import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import {localPort,localUpstream} from './dev/local-config.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const result = spawnSync(process.execPath, ['scripts/build.mjs'], {cwd: root, stdio: 'inherit'});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
const origin='http://127.0.0.1:'+localPort;
let alreadyRunning = false;
let health;
try {
  const response = await fetch(origin+'/api/health', {signal: AbortSignal.timeout(1500)});
  health=await response.json();
  alreadyRunning = health.service === 'nicokara-atlas';
} catch { /* No local server yet. */ }
if(alreadyRunning&&(health.frontend!=='vue'||health.serving!=='build'||health.localMode!==(localUpstream?'proxy':'isolated')||health.apiOrigin!==localUpstream))
  throw new Error('An older service or different configuration is using '+origin+'. Stop that service, then run pnpm start again.');
if (alreadyRunning) console.log('Local service already running: '+origin);
else await import('./local-server.mjs');
