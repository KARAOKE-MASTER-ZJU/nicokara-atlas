// Manual audit of previously downloaded metadata; not an offline regression.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {selectLlFans} from '../metadata/llfans-select.mjs';
test('actual download has 917 unique songs, unique version ownership, exact titles and final paginator',async()=>{const songs=JSON.parse(await readFile('outputs/llfans/songs.raw.json','utf8')),report=JSON.parse(await readFile('outputs/llfans/download-report.json','utf8')),enriched=JSON.parse(await readFile('outputs/llfans/versions.enriched.json','utf8'));assert.equal(songs.length,report.apiTotal);assert.equal(new Set(songs.map(s=>s.id)).size,songs.length);assert.equal(report.pages.at(-1).hasMorePages,false);const ids=songs.flatMap(s=>s.songVersions.map(v=>v.id));assert.equal(new Set(ids).size,ids.length);assert.equal(ids.length,report.fetchedVersions);for(let i=0;i<songs.length;i++)assert.equal(enriched[i].title,songs[i].name);});
test('historical catalog selects 915 minimal named versions after explicit LL exclusions',async()=>{
 const songs=JSON.parse(await readFile('outputs/llfans/songs.raw.json','utf8')),dictionary=JSON.parse(await readFile('outputs/llfans/artists.raw.json','utf8')).data;
 const r=selectLlFans(songs,dictionary,new Date().toISOString());assert.equal(r.selected.length,915);assert(!r.selected.some(s=>['249','625'].includes(s.song_id)));
 for(const v of r.selected){const candidates=songs.find(s=>s.id===v.song_id).songVersions.filter(v=>v.artistVariantId);assert(candidates.every(c=>BigInt(c.id)>=BigInt(v.version_id)));}
 assert(r.catalog.tracks.every(t=>t.songType===null));assert.equal(r.selected[0].song_id,'1');
});
