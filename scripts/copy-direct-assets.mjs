import {copyFileSync,mkdirSync} from 'node:fs';
import {directAssets,stampDirectAssets} from './direct-assets.mjs';
mkdirSync('dist/src',{recursive:true});
for(const file of directAssets)copyFileSync(file,'dist/'+file);
stampDirectAssets('dist');
console.log('Copied '+directAssets.length+' direct-open assets to dist/src.');
