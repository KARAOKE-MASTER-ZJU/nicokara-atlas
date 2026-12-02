import fs from 'node:fs';
import {createPool} from './dist/db/database.js';
import {saveLibrary, readLibrary} from './dist/domains/library/service.js';
import {inferVideoTags} from '@atlas/shared/rules/tag-rules.mjs';
const plan=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const ids=new Set(plan.rows.map(r=>r.id));
const pool=createPool();
try{
 const current=await readLibrary(pool),data=structuredClone(current.data);
 const changes=[];
 for(const v of data.videos){
  if(!ids.has(v.id)||v.tagIds.some(t=>t==='on'||t==='off'))continue;
  const split=v.title.lastIndexOf(' / ');
  const inferred=inferVideoTags(v.sourceTitle??(split<0?v.title:v.title.slice(0,split)),v.sourcePartTitle??(split<0?'':v.title.slice(split+3)),v.url);
  if(inferred.length===1){v.tagIds.push(inferred[0]);changes.push({id:v.id,url:v.url,tag:inferred[0]});}
 }
 for(const id of ['on','off'])if(!data.tags.some(t=>t.id===id))data.tags.push({id,name:id==='on'?'On Vocal':'Off Vocal',scope:'video'});
 if(process.argv.includes('--apply')&&changes.length)await saveLibrary(pool,data,current.version);
 console.log(JSON.stringify({applied:process.argv.includes('--apply'),changed:changes.length,changes}));
}finally{await pool.end();}
