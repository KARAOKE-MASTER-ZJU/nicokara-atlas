import { copyFileSync, mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import {createHash} from 'node:crypto';

const assets = [
  'src/skin.js',
  'src/imported-data.js',
  'src/cloud-config.js',
  'src/cloud.js',
  'src/standalone.js',
  'src/overlay-scrollbars.js',
  'src/vocal-tags.js',
  'src/search-rules.js',
  'src/new-resource-rules.js',
];

mkdirSync('dist/src', { recursive: true });
for (const file of assets) copyFileSync(file, `dist/${file}`);
let html=readFileSync('dist/index.html','utf8');
for(const file of assets){const hash=createHash('sha256').update(readFileSync(`dist/${file}`)).digest('hex').slice(0,12);html=html.replaceAll(`src="./${file}"`,`src="./${file}?v=${hash}"`).replaceAll(`src="/${file}"`,`src="/${file}?v=${hash}"`);}
writeFileSync('dist/index.html',html);

console.log(`Copied ${assets.length} direct-open assets to dist/src.`);
