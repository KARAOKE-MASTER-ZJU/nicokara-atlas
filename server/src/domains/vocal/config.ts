import {fileURLToPath} from 'node:url';

export const releaseRoot=fileURLToPath(new URL('../../../../',import.meta.url));
export const work=process.env.VOCAL_WORK_DIR||'/var/lib/nicokara-vocal';
export const python=process.env.VOCAL_PYTHON||'/opt/nicokara-vocal-test-20261011/env/bin/python';
