// Read-only offline replay. Snapshots contain public catalogue/source metadata;
// neither database connectivity nor publication is part of this command.
import fs from 'node:fs';
import {planSourceImport} from '@atlas/shared/rules/new-resource-rules.mjs';
import {searchCandidateGate} from '@atlas/shared/rules/search-rules.mjs';

const [snapshotPath,manifestPath,outputPath]=process.argv.slice(2);
if(!snapshotPath||!manifestPath)throw Error('Usage: node scripts/replay-resource-attribution.mjs snapshot.json manifest.json [report.json]');
const snapshot=JSON.parse(fs.readFileSync(snapshotPath,'utf8'));
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
const {library}=snapshot;
const metadata=new Map(snapshot.metadata.map(row=>[row.key.replace('video-metadata-v1:',''),row.data.metadata]));
const trackNames=new Map(library.tracks.map(track=>[track.id,track.title]));
const rows=[],summary={correct:0,disagreement:0,noAuto:0,versionDisagreement:0,collectionGate:0};
for(const group of manifest.groups){
 const first=group.cases[0],meta=metadata.get(group.bv);
 const item={bvid:group.bv,title:first.title,tags:first.sourceTags,description:meta?.description||first.description,parts:meta?.parts||[],metadataComplete:first.metadataComplete};
 const plan=planSourceImport(library.tracks,item,library.versions);
 for(const expected of group.cases){
  const prediction=plan.find(entry=>Number(entry.part.page)===expected.page);
  const state=!prediction?.trackId?'noAuto':expected.expectedTrackIds.includes(prediction.trackId)?'correct':'disagreement';
  summary[state]++;
  if(state==='correct'&&prediction.versionId&&!expected.expectedVersionIds.includes(prediction.versionId))summary.versionDisagreement++;
  if(state==='correct'&&searchCandidateGate(item.title,item.tags.join(' '),trackNames.get(prediction.trackId))==='collection')summary.collectionGate++;
  rows.push({id:expected.id,split:group.split,state,expectedTrackIds:expected.expectedTrackIds,expectedVersionIds:expected.expectedVersionIds,prediction});
 }
}
const report={sourceTime:snapshot.extractedAt,sourceVersion:snapshot.version,summary,rows};
if(outputPath)fs.writeFileSync(outputPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({sourceTime:report.sourceTime,summary},null,2));
