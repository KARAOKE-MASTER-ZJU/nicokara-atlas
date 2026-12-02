import {fileURLToPath} from 'node:url';
import {startVocalWorker} from './dist/workers/vocal.js';
export {runVocalQueue} from './dist/domains/vocal/runner.js';

if(process.argv[1]===fileURLToPath(import.meta.url))await startVocalWorker();
