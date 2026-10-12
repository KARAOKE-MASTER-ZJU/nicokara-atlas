import fs from 'node:fs';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
const context={window:{}};
vm.runInNewContext(fs.readFileSync('src/cloud-config.js','utf8'),context);
const c=context.window.NICOKARA_CLOUD_CONFIG;
// Windows HTTPS client works with the host's network configuration.
const ps=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $rows=Invoke-RestMethod -Uri '${c.supabaseUrl}/rest/v1/library_state?id=eq.main&select=data&limit=1' -Headers @{apikey='${c.supabaseAnonKey}';Authorization='Bearer ${c.supabaseAnonKey}'}; ConvertTo-Json -InputObject @($rows) -Depth 100 -Compress`;
const rows=JSON.parse(execFileSync('pwsh',['-NoProfile','-Command',ps],{encoding:'utf8',maxBuffer:20*1024*1024}));
const data=rows[0]?.data;
if(!data)throw new Error('No published library');
fs.mkdirSync('outputs', {recursive: true});
fs.writeFileSync('outputs/library-snapshot.json',JSON.stringify(data));
console.log(JSON.stringify({tracks:data.tracks.length,videos:data.videos.length,versions:data.versions.length,snapshot:'outputs/library-snapshot.json'}));
