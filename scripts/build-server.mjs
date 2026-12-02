import {spawnSync} from 'node:child_process';
import {rmSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ensureWorkspaceDependencies} from './dev/workspace-deps.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));

export function buildServer({check=false}={}) {
  ensureWorkspaceDependencies();
  if(!check)rmSync(new URL('../apps/server/dist/',import.meta.url),{recursive:true,force:true});
  const result=spawnSync(process.execPath,[
    'apps/server/node_modules/typescript/bin/tsc','-p','apps/server/tsconfig.json',...(check?['--noEmit']:[])
  ],{cwd:root,stdio:'inherit'});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status||1);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  buildServer({check:process.argv.includes('--check')});
