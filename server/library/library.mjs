import {enforcePerformerTags} from './performer-tags.mjs';
export {enforcePerformerTags} from './performer-tags.mjs';
import {saveHistorySnapshot} from './history.mjs';
import {enforceResourceStatus} from '../resources/resource-status.mjs';
import {resolveMergedTagReferences} from './tag-merges.mjs';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {transaction} from '../db/database.mjs';
import {enforceUploaderTags} from './uploader-tags.mjs';
import {recordActivity} from '../accounts/audit.mjs';
import {resourceIdentity} from '../../shared/rules/search-rules.mjs';
const context = vm.createContext({window: {}, URL});
vm.runInContext(readFileSync(new URL('../../src/app/library/backup-data.js', import.meta.url), 'utf8'), context);
vm.runInContext(readFileSync(new URL('../../src/app/library/library-changes.js', import.meta.url), 'utf8'), context);
export const validateLibrary = value => context.window.NicokaraBackup.validateLibrary(value);
export const conflict = () => Object.assign(new Error('云端曲库已有更新，本机修改已保留'), {status: 409, code: 'LIBRARY_CONFLICT'});
export function enforceReviewTags(data, previous) {
  const reject = () => { throw Object.assign(new Error('待审核标签只能用于新加入的资源'), {status:400}); };
  if ([...data.tracks,...data.versions].some(item => item.tagIds?.includes('pending-review'))) reject();
  const old = new Map((previous?.videos || []).map(video => [video.id,video]));
  const oldUrls = new Set((previous?.videos || []).map(video => video.url));
  for (const video of data.videos) {
    const original = old.get(video.id);
    const eligible = original ? original.reviewEligible === true : !oldUrls.has(video.url);
    if (video.tagIds?.includes('pending-review') && !eligible && !original?.tagIds?.includes('pending-review')) reject();
    if (eligible) video.reviewEligible = true;
    else delete video.reviewEligible;
  }
  const review = data.tags.find(tag => tag.id === 'pending-review');
  if (review) { if(!review.userEdited)review.name = '待审核'; review.scope = 'video'; }
}
export function enforceRecordingStatus(data) {
  enforceResourceStatus(data);
  enforcePerformerTags(data);
  const unknown=new Set(data.tracks.filter(t=>t.id==='unclassified-resources'||t.title==='未归类').map(t=>t.id));
  const unknownVersions=new Set(data.versions.filter(v=>unknown.has(v.trackId)).map(v=>v.id));
  const classified=new Map(data.videos.filter(v=>!unknownVersions.has(v.songVersionId)).map(v=>[resourceIdentity(v.url),v]));
  data.videos=data.videos.filter(video=>{
    const target=unknownVersions.has(video.songVersionId)&&classified.get(resourceIdentity(video.url));
    if(!target)return true;
    if(video.note&&!String(target.note||'').includes(video.note))target.note=[target.note,video.note].filter(Boolean).join('\n');
    return false;
  });
  let tag = data.tags.find(item => item.id === 'unrecorded');
  if (!tag) { tag={id:'unrecorded',name:'未收录',scope:'track'}; data.tags.push(tag); }
  tag.scope='track';if(!tag.userEdited)Object.assign(tag,{name:'未收录',category:'收录状态'});
  const resourceVersions=new Set(data.videos.filter(video=>video.available!==false).map(video => video.songVersionId));
  const recorded=new Set(data.versions.filter(version => resourceVersions.has(version.id)).map(version => version.trackId));
  for(const track of data.tracks) {
    track.tagIds=track.tagIds.filter(id => id!=='unrecorded');
    if(!recorded.has(track.id))track.tagIds.push('unrecorded');
  }
  resolveMergedTagReferences(data);
}
export function cleanupUnusedLibraryTags(data) {
  const used = new Set([...data.tracks,...data.versions,...data.videos].flatMap(item => item.tagIds));
  data.tags = data.tags.filter(tag => used.has(tag.id)||tag.userEdited||tag.sidebarGroup);
}
const recentSnapshots = new WeakMap();
const snapshotCacheMaxBytes = 32 * 1024 * 1024;
function rememberSnapshot(pool, row) {
  if (!row?.data) return;
  let cache = recentSnapshots.get(pool);
  if (!cache) { cache = new Map(); recentSnapshots.set(pool, cache); }
  if (cache.has(row.version)) return;
  const bytes = Buffer.byteLength(JSON.stringify(row.data));
  if (bytes > snapshotCacheMaxBytes) return;
  cache.set(row.version, {data: structuredClone(row.data), bytes, at: Date.now()});
  let total = [...cache.values()].reduce((n, item) => n + item.bytes, 0);
  for (const [version, item] of cache) {
    if (total <= snapshotCacheMaxBytes && cache.size <= 3 && Date.now() - item.at < 30 * 60 * 1000) break;
    cache.delete(version); total -= item.bytes;
  }
}
export async function readLibrary(pool) {
  const row = (await pool.query("SELECT data, version FROM library_state WHERE id = 'main'")).rows[0] || null;
  rememberSnapshot(pool, row);
  return row;
}
export async function readLibraryUpdate(pool, since) {
  // A version-only read avoids detoasting and serializing the entire JSONB value.
  const head=(await pool.query("SELECT version FROM library_state WHERE id = 'main'")).rows[0];
  if(!head)return null;
  if(since===head.version)return {version:head.version,unchanged:true};
  const cached = recentSnapshots.get(pool)?.get(since);
  const cachedBase = cached && Date.now() - cached.at < 30 * 60 * 1000 ? {version: since, data: cached.data} : null;
  const current=await readLibrary(pool);
  if(!current)return null;
  if(since===current.version)return {version:current.version,unchanged:true};
  if(since){
    const base=cachedBase || (await pool.query('SELECT data, version FROM library_history WHERE version = $1',[since])).rows[0];
    if(base){
      const update={version:current.version,baseVersion:since,delta:context.window.NicokaraLibraryChanges.delta(base.data,current.data)};
      // A large replacement is more efficient as a full snapshot.
      if(JSON.stringify(update).length<JSON.stringify(current).length)return update;
    }
  }
  return current;
}
export async function readLibraryVersion(pool, version) {
  const current = await readLibrary(pool);
  if (current?.version === version) return current;
  return (await pool.query('SELECT data, version FROM library_history WHERE version = $1', [version])).rows[0] || null;
}
export async function saveLibraryChanges(pool, changes, {compact = false, baseVersion,actor} = {}) {
  if (compact && typeof baseVersion !== 'string') throw Object.assign(new Error('同步基准版本无效'), {status: 400});
  try { context.window.NicokaraLibraryChanges.validate(changes); } catch (error) { error.status = 400; throw error; }
  const result = await transaction(pool, async client => {
    const current = (await client.query("SELECT data, version FROM library_state WHERE id = 'main' FOR UPDATE")).rows[0];
    if (!current) throw conflict();
    const base = compact ? (baseVersion === current.version ? current : (await client.query('SELECT data, version FROM library_history WHERE version = $1', [baseVersion])).rows[0]) : null;
    const respond = saved => base ? {version: saved.version, baseVersion, delta: context.window.NicokaraLibraryChanges.delta(base.data, saved.data)} : saved;
    const merged = context.window.NicokaraLibraryChanges.apply(current.data, changes);
    if (merged.conflicts.length) throw Object.assign(conflict(), {conflicts: merged.conflicts});
    let validated;
    try { validated = validateLibrary(merged.data); }
    catch (error) { throw Object.assign(conflict(), {message: `关联数据发生变化：${error.message}`, conflicts: [{group: 'relations', field: null, id: '', reason: error.message}]}); }
    enforceRecordingStatus(validated);
    enforceUploaderTags(validated, current.data);
    enforceReviewTags(validated, current.data);
    cleanupUnusedLibraryTags(validated);
    if (context.window.NicokaraLibraryChanges.equal(validated, current.data)) return respond(current);
    const version = randomUUID();
    await saveHistorySnapshot(client,current.version, current.data);
    const saved = (await client.query("UPDATE library_state SET data = $1, version = $2 WHERE id = 'main' AND version = $3 RETURNING data, version", [validated, version, current.version])).rows[0];
    if (!saved) throw conflict();
    await recordActivity(client,actor,'library.edit',{version,previousVersion:current.version,changes:context.window.NicokaraLibraryChanges.diff(current.data,validated)});
    return respond(saved);
  });
  return result;
}
export async function saveLibrary(pool, data, expectedVersion,actor) {
  if (expectedVersion === undefined || (expectedVersion !== null && typeof expectedVersion !== 'string')) {
    throw Object.assign(new Error('尚未读取云端版本，不能保存'), {status: 400});
  }
  let validated;
  try { validated = validateLibrary(data); } catch(error) { error.status = 400; throw error; }
  enforceRecordingStatus(validated);
  cleanupUnusedLibraryTags(validated);
  const version = randomUUID();
  const result = await transaction(pool, async client => {
    let result,previous={tags:[],tracks:[],versions:[],videos:[]};
    if (expectedVersion === null) {
      enforceUploaderTags(validated);
      enforceReviewTags(validated, null);
      result = await client.query("INSERT INTO library_state(id, data, version) VALUES ('main', $1, $2) ON CONFLICT DO NOTHING RETURNING data, version", [validated, version]);
    } else {
      // Row locking plus an exact version predicate prevents both concurrent writers from succeeding.
      const current = await client.query("SELECT data, version FROM library_state WHERE id = 'main' FOR UPDATE");
      if (current.rows[0]?.version !== expectedVersion) throw conflict();
      previous=current.rows[0].data;
      enforceUploaderTags(validated,current.rows[0].data);
      enforceReviewTags(validated, current.rows[0].data);
      await saveHistorySnapshot(client,expectedVersion,current.rows[0].data);
      result = await client.query("UPDATE library_state SET data = $1, version = $2 WHERE id = 'main' AND version = $3 RETURNING data, version", [validated, version, expectedVersion]);
    }
    if (!result.rows.length) throw conflict();
    await recordActivity(client,actor,'library.save',{version,previousVersion:expectedVersion,changes:context.window.NicokaraLibraryChanges.diff(previous,validated)});
    return result.rows[0];
  });
  return result;
}
