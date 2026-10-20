import {loadEnvFile} from 'node:process';
import {fileURLToPath} from 'node:url';
import {resolveLocalUpstream} from './local-api-proxy.mjs';
try { loadEnvFile(fileURLToPath(new URL('../../.env.local',import.meta.url))); }
catch(error) { if(error.code!=='ENOENT')throw error; }
export const localUpstream=resolveLocalUpstream();
