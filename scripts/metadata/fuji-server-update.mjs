import {mkdir,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createPool, transaction} from '../../server/dist/db/database.js';
import {importMetadata} from '../../server/dist/domains/metadata/metadata.js';
import {importFujiLibrary} from '../../server/dist/domains/metadata/fuji-library.js';
import {atomicJson} from './http.mjs';
import {sync} from './fuji-song-sync.mjs';
const out=resolve(process.env.FUJI_OUT??'outputs/idolmaster-originals');await mkdir(out,{recursive:true});
const pool=createPool(),lock=await pool.connect(),started=Date.now(),run={startedAt:new Date().toISOString(),status:'running'};
try{
 if(!(await lock.query('SELECT pg_try_advisory_lock(73311,9) AS locked')).rows[0].locked)throw Error('Fuji updater already running');
 await atomicJson(join(out,'latest-run.json'),run);
 const result=await sync({out,mode:process.argv.includes('--full')?'full':'incremental'});run.download=result.report;
 const previous=JSON.parse(await readFile(join(out,'last-success.json'),'utf8').catch(()=>'null'));
 if(previous&&result.songs.length<previous.retained*.9)throw Error('Unexpected source shrinkage >10%; review required, production unchanged');
 await pool.query(await readFile('server/metadata-schema.sql','utf8'));
 await transaction(pool,async client=>{run.libraryImport=await importFujiLibrary(client,result.songs);run.metadataImport=await importMetadata(pool,result.catalog,client);});
 run.status='success';run.retained=result.songs.length;await atomicJson(join(out,'last-success.json'),run);
}catch(e){run.status='failed';run.error=e.message;process.exitCode=1;console.error(e.stack);}
finally{run.finishedAt=new Date().toISOString();run.elapsedSeconds=(Date.now()-started)/1000;await atomicJson(join(out,'latest-run.json'),run);await atomicJson(join(out,`run-${Date.now()}.json`),run);await lock.query('SELECT pg_advisory_unlock(73311,9)');lock.release();await pool.end();console.log(JSON.stringify(run));}
