import {key, review} from '../scripts/metadata/model.mjs';
import {transaction} from './database.mjs';
import {splitBandoriPerformerCredits} from './metadata-performers.mjs';
import {appendImportedTrack,findSourceTrack} from './import-review.mjs';
import {applyCatalogReleaseDates,validRelease} from './song-release.mjs';

// Sidecar tables preserve the existing library JSON and all manually maintained fields.
export async function importMetadata(pool, catalog, existingClient = null) {
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const operation = async client => {
    for (const project of catalog.projects) await client.query('INSERT INTO metadata_projects(id,name,source) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=excluded.name,source=excluded.source', [project.id, project.name, project.source]);
    for (const [kind, items] of [['track', catalog.tracks], ['performer', catalog.performers], ['version', catalog.versions]]) {
      for (const item of items) {
        const sources = item.sources || [item.source];
        await client.query('INSERT INTO metadata_entities(id,kind,project_id,source_data) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET source_data=excluded.source_data,updated_at=now()', [item.id, kind, item.projectId, item]);
        for (const source of sources) await client.query('INSERT INTO metadata_sources(id,entity_id,source_id,url,collected_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id,entity_id) DO UPDATE SET url=excluded.url,collected_at=excluded.collected_at', [source.id, item.id, source.sourceId, source.url, source.collectedAt]);
      }
    }
    for (const version of catalog.versions) {
      await client.query('INSERT INTO metadata_version_tracks(version_id,track_id) VALUES($1,$2) ON CONFLICT(version_id) DO UPDATE SET track_id=excluded.track_id', [version.id, version.trackId]);
      await client.query('DELETE FROM metadata_version_performers WHERE version_id=$1', [version.id]);
      for (const performerId of new Set([...version.performerIds, ...(version.vocalistIds || [])])) await client.query('INSERT INTO metadata_version_performers(version_id,performer_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [version.id, performerId]);
    }
    for (const item of catalog.reviews) await client.query('INSERT INTO metadata_reviews(id,reason,evidence) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET evidence=excluded.evidence', [item.id, item.reason, item.evidence]);
    return {tracks: catalog.tracks.length, versions: catalog.versions.length, performers: catalog.performers.length};
  };
  return existingClient ? operation(existingClient) : transaction(pool, operation);
}
export function validateCatalog(catalog) {
  if (catalog.schemaVersion !== 1) throw new Error('Unsupported metadata schema');
  const sets = {};
  for (const field of ['projects', 'tracks', 'performers', 'versions', 'reviews']) {
    if (!Array.isArray(catalog[field])) throw new Error(`Missing ${field}`);
    sets[field] = new Set(catalog[field].map(item => item.id));
    if (sets[field].size !== catalog[field].length) throw new Error(`Duplicate ${field} IDs`);
  }
  for (const item of [...catalog.tracks, ...catalog.performers, ...catalog.versions]) {
    if(item.releaseDate!==undefined&&!validRelease(item.releaseDate))throw new Error('Invalid song release date');
    if (!sets.projects.has(item.projectId)) throw new Error('Unknown project');
    for (const source of item.sources || [item.source]) {
      const project = catalog.projects.find(p => p.id === item.projectId);
      if (!source?.id || !source.sourceId || !source.url || !(project.sources || [project.source]).includes(source.source) || !Number.isFinite(Date.parse(source.collectedAt))) throw new Error('Invalid source');
      const hostname = new URL(source.url).hostname;
      const expected = {llfans:['ll-fans.jp','api.ll-fans.jp'],llwiki: ['llwiki.org'], bandori: ['bandori.miraheze.org'], fujiwarahaji: ['fujiwarahaji.me', 'api.fujiwarahaji.me'], bestdori:['bestdori.com'],moenotes:['bdon.moe','metadata.bdon.moe']}[source.source];
      if (!expected?.includes(hostname)) throw new Error('Source outside project origin');
    }
  }
  for (const version of catalog.versions) {
    if (!sets.tracks.has(version.trackId) || !Array.isArray(version.performerIds) || !version.performerIds.length || version.performerIds.some(id => !sets.performers.has(id))) throw new Error('Dangling version association');
    if (catalog.tracks.find(t => t.id === version.trackId).projectId !== version.projectId || version.performerIds.some(id => catalog.performers.find(p => p.id === id).projectId !== version.projectId)) throw new Error('Cross-project version association');
    if (version.vocalistIds && (!Array.isArray(version.vocalistIds) || version.vocalistIds.some(id => !sets.performers.has(id) || catalog.performers.find(p => p.id === id).projectId !== version.projectId))) throw new Error('Dangling vocalist association');
  }
}

// Conservative preview adapter for existing Track/SongVersion/Tag UI data. It only appends;
// existing title matches are queued for review rather than modifying manual records.
export function previewLibrary(catalog, library) {
  catalog = splitBandoriPerformerCredits(catalog);
  validateCatalog(catalog);
  const result = structuredClone(library), reviews = {reviews: []};
  const trackIds = new Map();
  for (const track of catalog.tracks) {
    const target=findSourceTrack(result,track.id)||appendImportedTrack(result,{id:track.id,title:track.title,aliases:track.aliases||[],note:'',tagIds:[]});
    trackIds.set(track.id,target.id);
    if(target.importReview?.status==='pending')review(reviews,'existing_library_title_match',{trackId:track.id,title:track.title,candidateIds:target.importReview.candidateIds});
  }
  const usedCredits=new Set(catalog.versions.flatMap(v=>[...v.performerIds,...v.vocalistIds||[]]));
  for (const performer of catalog.performers.filter(p=>usedCredits.has(p.id))) {
    const id = `performer-metadata:${key(performer.id)}`;
    if (!result.tags.some(t => t.id === id)) result.tags.push({id, name: performer.name, aliases: [], category: 'performer', scope: 'songVersion', status: 'active'});
  }
  for (const version of catalog.versions) {
    if (!trackIds.has(version.trackId) || result.versions.some(v => v.id === version.id)) continue;
    const creditIds = [...new Set([...version.performerIds, ...(version.vocalistIds || [])])];
    result.versions.push({id: version.id, trackId: trackIds.get(version.trackId), displayName: creditIds.map(id => catalog.performers.find(p => p.id === id).name).join(' × '), note: '', tagIds: creditIds.map(id => `performer-metadata:${key(id)}`)});
  }
  applyCatalogReleaseDates(result,catalog);
  return {library: result, reviews: reviews.reviews};
}
