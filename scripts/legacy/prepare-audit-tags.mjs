import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const analysis=JSON.parse(await fs.readFile('outputs/library-audit-20261010-analysis.json','utf8'));
const source=JSON.parse(await fs.readFile('outputs/library-audit-20261010-snapshot.json','utf8'));
const plans=analysis.review.map(r=>({id:r.id,url:r.url,title:r.title,sourceTitle:r.sourceTitle,part:r.part,versionId:r.versionId,trackId:r.trackId,tag:r.action.startsWith('建议')?'audit-pending-delete':'audit-pending-recheck'}));
const definitions=[{id:'audit-pending-delete',name:'待删除',scope:'video',category:'审核状态',sidebarScope:'resource',sidebarGroup:'审核状态',userEdited:true},{id:'audit-pending-recheck',name:'待复核',scope:'video',category:'审核状态',sidebarScope:'resource',sidebarGroup:'审核状态',userEdited:true}];
function applyAuditTags(current,plans,definitions){
 const data=structuredClone(current),videos=new Map(data.videos.map(v=>[v.id,v])),versions=new Map(data.versions.map(v=>[v.id,v]));
 const addedTags=[],changedIds=[],skipped=[],counts=Object.fromEntries(definitions.map(t=>[t.id,0]));
 assert.equal(new Set(plans.map(p=>p.id)).size,plans.length,'Duplicate target');
 for(const definition of definitions){const old=data.tags.find(t=>t.id===definition.id);if(old){assert.equal(old.name,definition.name);assert.equal(old.scope,'video');}else{data.tags.push(definition);addedTags.push(definition.id);}}
 for(const p of plans){const v=videos.get(p.id);if(!v||v.url!==p.url||v.songVersionId!==p.versionId||versions.get(v.songVersionId)?.trackId!==p.trackId||v.title!==p.title||(v.sourceTitle||v.title)!==p.sourceTitle||(v.sourcePartTitle||'')!==p.part){skipped.push(p.id);continue;}
  assert.ok(Object.hasOwn(counts,p.tag));counts[p.tag]++;if(!v.tagIds.includes(p.tag)){v.tagIds.push(p.tag);changedIds.push(p.id);}}
 assert.deepEqual(data.tracks,current.tracks);assert.deepEqual(data.versions,current.versions);assert.equal(data.videos.length,current.videos.length);
 for(let i=0;i<data.videos.length;i++){const a=structuredClone(data.videos[i]),b=current.videos[i];a.tagIds=a.tagIds.filter(id=>!plans.some(p=>p.id===a.id&&p.tag===id)&&!b.tagIds.includes(id));assert.deepEqual(a,{...b,tagIds:[]},'Only planned tags may change');}
 assert.deepEqual(data.tags.filter(t=>!addedTags.includes(t.id)),current.tags);
 return {data,report:{counts,changedIds,skipped,addedTags}};
}
// Verify the full proposed data change against the audited snapshot.
const proposed=applyAuditTags(source.data,plans,definitions);assert.equal(proposed.report.skipped.length,0);assert.equal(proposed.report.changedIds.length,1388);console.log(JSON.stringify({localVerified:true,counts:proposed.report.counts}));
const payload={sourceVersion:source.version,plans,definitions};
await fs.writeFile('outputs/audit-tags-20261010-plan.json',JSON.stringify(payload));
const code=`import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPool,transaction} from './server/db/database.mjs';
import {validateLibrary} from './server/library/library.mjs';
import {recordActivity} from './server/accounts/audit.mjs';
const payload=${JSON.stringify(payload)};
${applyAuditTags.toString()}
const pool=createPool();
try{const result=await transaction(pool,async client=>{
 const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
 const {data,report}=applyAuditTags(current.data,payload.plans,payload.definitions);
 validateLibrary(data);
 if(report.skipped.length)throw Error('Audit targets changed: '+JSON.stringify(report.skipped));
 const details={previousVersion:current.version,auditSourceVersion:payload.sourceVersion,counts:report.counts,resources:current.data.videos.length,changed:report.changedIds.length,tags:payload.definitions};
 if(process.env.AUDIT_TAG_APPLY!=='yes')return {...details,dryRun:true};
 if(!report.changedIds.length&&!report.addedTags.length)return {...details,unchanged:true};
 const backup='/var/lib/nicokara-migration/audit-before-tags-'+Date.now()+'-'+randomUUID()+'.json';
 await fs.writeFile(backup,JSON.stringify(current),{flag:'wx',mode:0o600});
 await client.query('INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[current.version,current.data]);
 const version=randomUUID();
 const result=await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main' AND version=$3 RETURNING version",[data,version,current.version]);
 assert.equal(result.rowCount,1);
 await recordActivity(client,{id:'codex-audit-20261010',username:'用户授权曲库审计标注',kind:'system'},'library.audit-labels',{...details,version,changedIds:report.changedIds});
 return {...details,version,backup,success:true};
});console.log(JSON.stringify(result));}finally{await pool.end();}
`;
await fs.writeFile('outputs/audit-tags-20261010-remote.mjs',code);
for(const apply of [false,true]){const shell=`set -euo pipefail\ncd /opt/nicokara-atlas/current\nset -a\n. /etc/nicokara-atlas/app.env\nset +a\nAUDIT_TAG_APPLY=${apply?'yes':'no'} /opt/node-v24.19.0-linux-x64/bin/node --input-type=module <<'AUDIT_NODE_END'\n${code}\nAUDIT_NODE_END\n`;
await fs.writeFile('outputs/audit-tags-20261010-'+(apply?'apply':'dryrun')+'.sh',shell);}
