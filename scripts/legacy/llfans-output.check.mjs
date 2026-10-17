// Manual audit of previously downloaded metadata; not an offline regression.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('actual download has 917 unique songs, unique version ownership, exact titles and final paginator',async()=>{const songs=JSON.parse(await readFile('outputs/llfans/songs.raw.json','utf8')),report=JSON.parse(await readFile('outputs/llfans/download-report.json','utf8')),enriched=JSON.parse(await readFile('outputs/llfans/versions.enriched.json','utf8'));assert.equal(songs.length,report.apiTotal);assert.equal(new Set(songs.map(s=>s.id)).size,songs.length);assert.equal(report.pages.at(-1).hasMorePages,false);const ids=songs.flatMap(s=>s.songVersions.map(v=>v.id));assert.equal(new Set(ids).size,ids.length);assert.equal(ids.length,report.fetchedVersions);for(let i=0;i<songs.length;i++)assert.equal(enriched[i].title,songs[i].name);});
