import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import path from 'node:path';
import {copyRuntimeDependencies} from '../../scripts/build/copy-runtime-dependencies.mjs';

test('release keeps nested dependency versions, parent resolution, and missing optional packages',()=>{
  const root=path.resolve('outputs');mkdirSync(root,{recursive:true});
  const temporary=mkdtempSync(path.join(root,'runtime-deps-'));
  assert.ok(temporary.startsWith(root+path.sep));
  const projectRoot=path.join(temporary,'project'),target=path.join(temporary,'release');
  function pkg(relative,meta){const directory=path.join(projectRoot,relative);mkdirSync(directory,{recursive:true});writeFileSync(path.join(directory,'package.json'),JSON.stringify(meta));}
  try{
    pkg('',{});
    pkg('node_modules/app',{name:'app',dependencies:{shared:'1',string_decoder:'1'},optionalDependencies:{absent:'1'}});
    pkg('node_modules/string_decoder',{name:'string_decoder',version:'1'});
    pkg('node_modules/app/node_modules/shared',{name:'shared',version:'1',dependencies:{leaf:'1'}});
    pkg('node_modules/shared',{name:'shared',version:'2'});
    pkg('node_modules/leaf',{name:'leaf',version:'1'});
    pkg('node_modules/dev-only',{name:'dev-only'});
    assert.equal(copyRuntimeDependencies({projectRoot,target,dependencies:['app','shared']}),5);
    const meta=relative=>JSON.parse(readFileSync(path.join(target,'node_modules',relative,'package.json'),'utf8'));
    assert.equal(meta('app/node_modules/shared').version,'1');assert.equal(meta('shared').version,'2');assert.equal(meta('leaf').version,'1');
    assert.equal(existsSync(path.join(target,'node_modules/dev-only')),false);
    assert.throws(()=>copyRuntimeDependencies({projectRoot,target,dependencies:['missing']}),/Missing runtime dependency/);
  }finally{rmSync(temporary,{recursive:true,force:true});}
});
