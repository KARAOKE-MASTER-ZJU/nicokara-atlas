import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const context=vm.createContext({window:{},URL});
vm.runInContext(readFileSync(new URL('../src/app/song-release.js',import.meta.url),'utf8'),context);
export const {validDate,validRelease,assign:assignSongRelease}=context.window.NicokaraSongRelease;

export function llSongRelease(record) {
 const date=validDate(record.song_released_on)?record.song_released_on:null;
 if(date)return {date,source:'llfans',sourceUrl:record.source_url,basis:'song-release'};
 const releases=(record.releases||[]).filter(r=>validDate(r.released_at)).sort((a,b)=>a.released_at.localeCompare(b.released_at));
 if(!releases.length)return null;
 return {date:releases[0].released_at,source:'llfans',sourceUrl:record.source_url,basis:'earliest-known-disc'};
}

export function applyCatalogReleaseDates(library,catalog) {
 let updated=0;
 for(const source of catalog.tracks) {
  const target=library.tracks.find(t=>t.id===source.id||(t.additionalIds||[]).includes(source.id));
  const release=source.releaseDate||(source.llfans?llSongRelease(source.llfans):null);
  if(target&&assignSongRelease(target,release))updated++;
 }
 return updated;
}
