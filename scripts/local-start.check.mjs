import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const child=spawn(process.execPath,['scripts/local-server.mjs'],{env:{...process.env,NICOKARA_API_UPSTREAM:'',NICOKARA_ALLOW_REMOTE_API:'false',NICOKARA_LOCAL_PORT:'0'},stdio:['ignore','pipe','pipe']});
let errors='';child.stderr.on('data',chunk=>{errors+=chunk;});
try {
  const origin=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Local server did not become ready: '+errors)),10000);
    child.once('error',error=>{clearTimeout(timeout);reject(error);});
    child.once('exit',()=>{clearTimeout(timeout);reject(Error('Local server exited: '+errors));});
    child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timeout);resolve(match[0]);}});
  });
  const health=await (await fetch(origin+'/api/health')).json();
  assert.equal(health.localMode,'isolated');assert.equal(health.apiOrigin,'');
  const config=await (await fetch(origin+'/src/cloud-config.js?v=smoke')).text();
  assert.match(config,/NICOKARA_CLOUD_CONFIG = \{\}/);
  for(const method of ['GET','POST','PATCH','DELETE'])assert.equal((await fetch(origin+'/api/library',{method})).status,503);
  const index=await fetch(origin+'/');assert.equal(index.status,200);assert.match(await index.text(),/standalone\.js/);
  assert.equal(errors,'');
  console.log('Local startup passed: build served, browser cloud disabled, all database API methods blocked.');
} finally {
  if(child.exitCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
}
