import {createHash} from 'node:crypto';
import {parseImportSource} from '../../worker/source-import.mjs';
export function importSourceKey(source){return source.kind+':'+JSON.stringify(parseImportSource(source.kind,source.input));}
export function importItemFingerprint(item){return createHash('sha256').update(JSON.stringify([item.bvid,item.title||'',item.sourceSignature||'',!!item.unavailable])).digest('hex');}
export const incrementalImportSchema=`CREATE TABLE IF NOT EXISTS resource_import_seen (
 source_key text NOT NULL,bvid text NOT NULL,fingerprint text NOT NULL,
 processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(source_key,bvid));
 ALTER TABLE resource_search_jobs ADD COLUMN IF NOT EXISTS skipped integer NOT NULL DEFAULT 0;`;
