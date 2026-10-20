import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('frontend source defaults to browser-local data, production package explicitly opts in',()=>{
  const local={window:{}};
  vm.runInNewContext(readFileSync('src/cloud-config.js','utf8'),local);
  assert.deepEqual(Object.keys(local.window.NICOKARA_CLOUD_CONFIG),[]);
  const production={window:{}};
  vm.runInNewContext(readFileSync('server/cloud-config.ecs.js','utf8'),production);
  assert.equal(production.window.NICOKARA_CLOUD_CONFIG.provider,'ecs');
  assert.equal(production.window.NICOKARA_CLOUD_CONFIG.apiBase,'');
});
test('database test guard ignores production variables and rejects remote or non-test databases',()=>{
  for(const value of ['', 'postgresql://localhost/production','postgresql://example.test/atlas_test','postgresql://localhost/atlas_test?host=example.test']){
    const result=spawnSync(process.execPath,['tests/helpers/test-database-env.mjs'],{env:{...process.env,DATABASE_URL:'postgresql://example.test/production',ATLAS_TEST_DATABASE_URL:value},encoding:'utf8'});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/ATLAS_TEST_DATABASE_URL|loopback atlas_test/);
  }
  const result=spawnSync(process.execPath,['tests/helpers/test-database-env.mjs'],{env:{...process.env,ATLAS_TEST_DATABASE_URL:'postgresql://127.0.0.1/atlas_test'},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
