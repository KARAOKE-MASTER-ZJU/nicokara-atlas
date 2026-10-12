import {readFile,writeFile} from 'node:fs/promises';
const text=await readFile('outputs/llfans/raw/chunks/37u49yxxw35ul.js','utf8');
const queries=[...text.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(x=>{try{return JSON.parse(x[0]);}catch{return '';}}).filter(x=>/^\s*(query|fragment)/.test(x));
await writeFile('outputs/llfans/raw/frontend-queries.json',JSON.stringify(queries,null,2));
console.log(queries.length);
console.log(queries.filter(x=>/SongDetail|ArtistVariant|MemberContext|CastContext/.test(x)).join('\n'));
