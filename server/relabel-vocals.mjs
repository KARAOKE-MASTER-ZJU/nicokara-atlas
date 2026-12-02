import fs from 'node:fs';
import {createPool} from './dist/db/database.js';
import {readLibrary, saveLibrary} from './dist/domains/library/service.js';
import {relabelVocals} from '../scripts/maintenance/relabel-vocals.mjs';
const pool=createPool();
try{
 const current=await readLibrary(pool),reference=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 const result=relabelVocals(current.data,reference);
 if(process.argv.includes('--apply'))await saveLibrary(pool,result.data,current.version);
 fs.writeFileSync('/var/tmp/vocal-relabel-result-20261007.json',JSON.stringify(result));
 console.log(JSON.stringify({applied:process.argv.includes('--apply'),changed:result.changes.length,conflicts:result.conflicts.length}));
}finally{await pool.end();}
