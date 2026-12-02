import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import { createPool, transaction } from '#atlas-server/dist/infra/db/database.js';
import {applyAssociationReview} from '#atlas-server/dist/domains/resources/association-review.js';
import { validateLibrary } from '#atlas-server/dist/modules/library/model.js';
import { requireLockedLibrary, replaceLockedLibrary } from '#atlas-server/dist/modules/library/repository.js';
import {recordActivity} from '#atlas-server/dist/domains/accounts/repository.js';

const review=JSON.parse(await readFile(new URL('./reviews/fuji-resource-associations-20261013.json',import.meta.url),'utf8'));
const apply=process.argv.includes('--apply');
const out=resolve(process.env.ASSOCIATION_REVIEW_OUT||'outputs/association-cleanup');
await mkdir(out,{recursive:true});
const pool=createPool();
try{
 const result=await transaction(pool,async client=>{
  const row=await requireLockedLibrary(client);
  const {library,report}=applyAssociationReview(row.data,review);
  if(apply&&report.removed){
   validateLibrary(library);
   const backup=join(out,'before-'+row.version+'.json');
   await writeFile(backup,JSON.stringify(row),{mode:0o600,flag:'wx'});
   const version=await replaceLockedLibrary(client,row,library,{background:false});
   await recordActivity(client,{id:'association-review',username:'资源关联核对',kind:'system'},'resource-association.cleanup',{...report,previousVersion:row.version,version});
   return {applied:true,backup,previousVersion:row.version,version,...report};
  }
  return {applied:false,version:row.version,...report};
 });
 await writeFile(join(out,apply?'applied-report.json':'preview-report.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify(result));
}finally{await pool.end();}
