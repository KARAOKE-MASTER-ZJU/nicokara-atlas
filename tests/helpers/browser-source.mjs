import {readFileSync} from 'node:fs';
import path from 'node:path';

const parts = JSON.parse(readFileSync('config/browser-app.json', 'utf8'));
const paths = new Map(parts.map(file => [path.basename(file, '.js'), file]));
export function browserSourcePath(name) {
  const file = paths.get(name);
  if (!file) throw new Error('Unknown browser source: ' + name);
  return file;
}
