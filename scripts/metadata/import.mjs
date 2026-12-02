import {readFile, writeFile} from 'node:fs/promises';
import {createPool} from '#atlas-server/dist/db/database.js';
import {importMetadata, previewLibrary, validateCatalog} from '#atlas-server/dist/domains/metadata/metadata.js';

const args = process.argv.slice(2);
const value = name => args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const catalog = JSON.parse(await readFile(value('catalog') || 'outputs/song-metadata/catalog.json', 'utf8'));
validateCatalog(catalog);
if (value('library')) {
  const library = JSON.parse(await readFile(value('library'), 'utf8'));
  await writeFile(value('preview') || 'outputs/song-metadata/library-preview.json', JSON.stringify(previewLibrary(catalog, library), null, 2));
} else if (args.includes('--apply')) {
  const pool = createPool();
  try { console.log(await importMetadata(pool, catalog)); } finally { await pool.end(); }
} else console.log({mode: 'validate-only', tracks: catalog.tracks.length, versions: catalog.versions.length});
