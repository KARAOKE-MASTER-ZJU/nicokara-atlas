import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
const root='outputs/llfans/raw';
await mkdir(root+'/chunks',{recursive:true});
const html=await readFile(root+'/'+(process.argv[2]||'frontend.html'),'utf8');
const paths=[...html.matchAll(/src="([^"]+\.js)"/g)].map(x=>x[1]);
for(const f of await readdir(root+'/chunks')) {const text=await readFile(root+'/chunks/'+f,'utf8'); for(const m of text.matchAll(/"(static\/chunks\/[^"]+\.js)"/g)) paths.push('/_next/'+m[1]);}
for(const path of new Set(paths)) {
 const file=root+'/chunks/'+path.split('/').pop();
 try {await readFile(file);continue;}catch{}
 const r=await fetch('https://ll-fans.jp'+path);
 const body=await r.text();await writeFile(file,body);
 if(!r.ok||/captcha|Just a moment/i.test(body))throw Error(`Access stopped: ${r.status}`);
 await new Promise(r=>setTimeout(r,600));
}
