import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {exactHomonymGroups} from '../maintenance/exact-homonyms.mjs';
const source=JSON.parse(await fs.readFile(process.argv[2]||'outputs/exact-homonyms-20261010-snapshot.json','utf8'));
const d=source.data,groups=exactHomonymGroups(d.tracks),tags=new Map(d.tags.map(t=>[t.id,t]));
const favoriteRows=JSON.parse((await fs.readFile('outputs/exact-homonyms-favorite-counts.json','utf8')).replace(/^\uFEFF/,'')),favorites=new Map(favoriteRows.map(r=>[r.item_id,r.favorites]));
const versions=new Map(d.versions.map(v=>[v.id,v.trackId]));
const describe=t=>{const vs=d.versions.filter(v=>v.trackId===t.id),videos=d.videos.filter(v=>versions.get(v.songVersionId)===t.id);return {id:t.id,title:t.title,projects:t.tagIds.map(id=>tags.get(id)).filter(tag=>tag?.category==='企划'||tag?.id.startsWith('metadata-project:')).map(t=>t.name),trackTags:t.tagIds.map(id=>tags.get(id)?.name),performers:vs.map(v=>v.displayName).filter(Boolean),resources:videos.length,urls:[...new Set(videos.map(v=>v.url))].sort(),favorites:favorites.get(t.id)||0,dependentFavorites:[...vs,...videos].reduce((n,r)=>n+(favorites.get(r.id)||0),0),note:t.note,aliases:t.aliases};};
const report=groups.map(({title,tracks})=>{
 const records=tracks.map(describe),sameCredits=records.every(r=>JSON.stringify(r.performers.toSorted())===JSON.stringify(records[0].performers.toSorted())),sameProjects=records.every(r=>JSON.stringify(r.projects.toSorted())===JSON.stringify(records[0].projects.toSorted())),sameResources=records.every(r=>JSON.stringify(r.urls)===JSON.stringify(records[0].urls));
 let classification,recommendation,preferredId=null;
 if(sameCredits&&sameProjects&&sameResources){classification=records.every(r=>r.performers.length)?'疑似重复录入':'疑似重复录入，歌手缺失';const ranked=records.toSorted((a,b)=>b.favorites-a.favorites||b.dependentFavorites-a.dependentFavorites||b.resources-a.resources);preferredId=ranked[0].id;recommendation='建议保留 '+preferredId+' 作为主记录；其余记录在核对来源后合并，先迁移收藏、标签、备注及版本引用。'+(records.every(r=>r.performers.length)?'':'两条均缺少歌手，合并前需补充作品身份。');}
 else if(title==='START!! True dreams'){classification='跨目录疑似同作品';preferredId=tracks.find(t=>t.id.startsWith('llfans:'))?.id;recommendation='建议以 Love Live! / Liella! 来源记录为主，保留全部企划及翻唱版本；邦多利记录资源是主记录资源的子集，核对录音版本后合并。';}
 else if(title==='異次元★♥BIGBANG'){classification='跨企划联名曲候选';preferredId=tracks.find(t=>t.id.startsWith('llfans:'))?.id;recommendation='建议以列出7位成员的 Love Live! 记录为主，保留两个企划的标签与来源；偶像大师记录仅列3位成员。先确认是同一作品及版本，再决定合并。';}
 else {classification='不同歌手或企划的同名歌曲';recommendation='建议分别保留全部记录，按企划和歌手区分；资源相同不能证明作品相同，需单独复核共用资源。';}
 return {title,classification,recommendation,preferredId,records};
});
const definition={id:'audit-exact-same-title',name:'同名歌曲',scope:'track',category:'同名检查',sidebarScope:'song',sidebarGroup:'同名检查',userEdited:true};
const plans=groups.flatMap(g=>g.tracks.map(t=>({id:t.id,title:g.title}))),payload={sourceVersion:source.version,definition,plans};
function applyExactHomonyms(current,payload){
 const data=structuredClone(current),groups=exactHomonymGroups(data.tracks),actual=groups.flatMap(g=>g.tracks.map(t=>({id:t.id,title:g.title}))).sort((a,b)=>a.id.localeCompare(b.id));
 assert.deepEqual(actual,payload.plans.toSorted((a,b)=>a.id.localeCompare(b.id)),'Exact homonym groups changed; recheck before writing');
 const existing=data.tags.find(t=>t.id===payload.definition.id);if(existing){assert.equal(existing.name,payload.definition.name);assert.equal(existing.scope,'track');}else data.tags.push(payload.definition);
 const targets=new Set(actual.map(t=>t.id)),changedIds=[];
 for(const t of data.tracks)if(targets.has(t.id)&&!t.tagIds.includes(payload.definition.id)){t.tagIds.push(payload.definition.id);changedIds.push(t.id);}
 const restored=structuredClone(data);if(!existing)restored.tags=restored.tags.filter(t=>t.id!==payload.definition.id);
 const oldTracks=new Map(current.tracks.map(t=>[t.id,t]));for(const t of restored.tracks)if(!oldTracks.get(t.id).tagIds.includes(payload.definition.id))t.tagIds=t.tagIds.filter(id=>id!==payload.definition.id);
 assert.deepEqual(restored,current,'Only planned song tags may change');
 return {data,groups:groups.length,tagged:targets.size,changedIds};
}
assert.equal(applyExactHomonyms(d,payload).tagged,38);
const summary={source:'https://47.114.43.254/api/library',sourceVersion:source.version,matching:'title === title; case, punctuation, whitespace, full/half width and Unicode representation are significant; no trim or normalization',groupCount:groups.length,trackCount:plans.length,report};
await fs.writeFile('outputs/exact-homonyms-20261010-report.json',JSON.stringify(summary,null,2));
await fs.writeFile('outputs/exact-homonyms-20261010-plan.json',JSON.stringify(payload,null,2));
const code=`import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPool,transaction} from './server/db/database.mjs';
import {validateLibrary} from './server/library/library.mjs';
import {recordActivity} from './server/accounts/audit.mjs';
const payload=${JSON.stringify(payload)};
${exactHomonymGroups.toString()}
${applyExactHomonyms.toString()}
const pool=createPool();
try{const result=await transaction(pool,async client=>{
 const current=(await client.query("SELECT data,version FROM library_state WHERE id='main' FOR UPDATE")).rows[0];
 const {data,groups,tagged,changedIds}=applyExactHomonyms(current.data,payload);validateLibrary(data);
 const details={previousVersion:current.version,auditSourceVersion:payload.sourceVersion,groups,tagged,changed:changedIds.length,tag:payload.definition};
 if(process.env.EXACT_HOMONYMS_APPLY!=='yes')return {...details,dryRun:true};
 if(!changedIds.length)return {...details,unchanged:true};
 const backup='/var/lib/nicokara-migration/exact-homonyms-before-tags-'+Date.now()+'-'+randomUUID()+'.json';await fs.writeFile(backup,JSON.stringify(current),{flag:'wx',mode:0o600});
 await client.query('INSERT INTO library_history(version,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[current.version,current.data]);
 const version=randomUUID();const result=await client.query("UPDATE library_state SET data=$1,version=$2 WHERE id='main' AND version=$3 RETURNING version",[data,version,current.version]);assert.equal(result.rowCount,1);
 await recordActivity(client,{id:'codex-exact-homonyms-20261010',username:'用户授权严格同名歌曲标注',kind:'system'},'library.exact-homonym-tags',{...details,version,changedIds});
 return {...details,version,backup,success:true};
});console.log(JSON.stringify(result));}finally{await pool.end();}
`;
await fs.writeFile('outputs/exact-homonyms-20261010-remote.mjs',code);
console.log(JSON.stringify({groups:groups.length,tracks:plans.length,classifications:Object.fromEntries([...new Set(report.map(g=>g.classification))].map(c=>[c,report.filter(g=>g.classification===c).map(g=>g.title)])),preferred:report.filter(g=>g.preferredId).map(g=>({title:g.title,id:g.preferredId}))},null,2));
