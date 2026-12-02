import {fileURLToPath,pathToFileURL} from 'node:url';
import {ensureWorkspaceDependencies} from './workspace-deps.mjs';

ensureWorkspaceDependencies();
const root=fileURLToPath(new URL('../../',import.meta.url));
const cli=fileURLToPath(new URL('../../apps/web/node_modules/vite/bin/vite.js',import.meta.url));
process.chdir(root);
process.argv.splice(1,1,cli,'apps/web');
await import(pathToFileURL(cli).href);
