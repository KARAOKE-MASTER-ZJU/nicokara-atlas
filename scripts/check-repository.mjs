import {execFileSync} from 'node:child_process';
import {readFileSync,statSync} from 'node:fs';
const git=args=>execFileSync('git',args,{encoding:'utf8',maxBuffer:20*1024*1024});
const files=[...new Set(git(['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean))];
const ignored=git(['ls-files','--cached','--ignored','--exclude-standard','-z']).split('\0').filter(Boolean);
const errors=ignored.map(file=>`${file}: ignored file is still tracked/staged`);
const forbidden=/(?:^|\/)(?:node_modules|dist|outputs|archives|backups|credentials|secrets|\.tools|\.cache|\.codex|\.agents|\.aws|\.workbench|\.ssh)(?:\/|$)|(?:\.pem|\.key|\.pfx|\.p12|\.dpapi|\.dump|\.backup|\.sqlite\d*|\.db|\.log|\.zip|\.tar\.gz)$/i;
const patterns=[
  ['private key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['access token',/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|LTAI[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16})/],
  ['JWT',/\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}/],
];
let total=0;
for(const file of files){
  if(forbidden.test(file)||/(?:^|\/)\.env(?:\.|$)/.test(file)&&!file.endsWith('.example'))errors.push(`${file}: local/private artifact`);
  const size=statSync(file).size;total+=size;
  if(size>50*1024*1024)errors.push(`${file}: exceeds 50 MiB`);
  const body=readFileSync(file);if(body.includes(0))continue;
  for(const [i,line] of body.toString('utf8').split('\n').entries())for(const [label,pattern] of patterns)if(pattern.test(line))errors.push(`${file}:${i+1}: possible ${label} (value hidden)`);
}
for(const file of ['src/imported-data.json','tests/fixtures/published-library.json']){
  const walk=value=>{if(!value||typeof value!=='object')return;for(const [key,child] of Object.entries(value)){if(/^(?:users|profiles|sessions|password|password_hash|email|cookie|access_token|refresh_token|favorites|actor_id|actor_name)$/i.test(key))errors.push(`${file}: unexpected private-data field ${key}`);walk(child);}};
  walk(JSON.parse(readFileSync(file,'utf8')));
}
if(errors.length){console.error(errors.join('\n'));process.exitCode=1;}
else console.log(`Repository check passed: ${files.length} files, ${(total/1024/1024).toFixed(2)} MiB; no tracked ignored artifacts or known secret patterns. Review new data manually before every push.`);
