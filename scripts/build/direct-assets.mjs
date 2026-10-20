import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

export const directAssets = ['skin.js', 'imported-data.js', 'cloud-config.js', 'cloud.js', 'standalone.js', 'overlay-scrollbars.js', 'vocal-tags.js', 'search-rules.js', 'new-resource-rules.js'].map(name => 'src/' + name);
export function stampDirectAssets(directory) {
  let html = readFileSync(path.join(directory, 'index.html'), 'utf8');
  for (const file of directAssets) {
    const hash = createHash('sha256').update(readFileSync(path.join(directory, file))).digest('hex').slice(0,12);
    const pattern = new RegExp('src="(?:\\./|/)' + file.replaceAll('.', '\\.') + '(?:\\?v=[a-f0-9]+)?"', 'g');
    html = html.replace(pattern, `src="./${file}?v=${hash}"`);
  }
  writeFileSync(path.join(directory, 'index.html'), html);
}
