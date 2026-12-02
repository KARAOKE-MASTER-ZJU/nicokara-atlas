import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const files=JSON.parse(readFileSync('config/runtime-files.json','utf8'));
const builtServer=()=>{
  const root='server/dist';
  return readdirSync(root,{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile())
    .map(entry=>path.join(entry.parentPath,entry.name).split(path.sep).join('/'));
};
test('release manifest keeps runtime imports and operational assets while excluding tests and historical outputs',()=>{
  const included=new Set(files);
  assert.equal(included.size,files.length);
  for(const required of ['server/index.mjs','server/backup.mjs','server/restore-check.mjs','server/vocal-worker.mjs','server/schedule-worker.mjs','server/schema.sql','scripts/vocal-detect/try_panns.py'])assert.ok(included.has(required),required);
  const runtime=new Set([...included,...builtServer()]);
  for(const file of runtime){
    assert.ok(!/(?:\.check|\.pg-check|\.integration)\.mjs$|\.md$|\/legacy\/|\/reviews\//.test(file),file);
    assert.ok(existsSync(file),file);
    if(!/\.(?:js|mjs)$/.test(file))continue;
    const source=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
    const validate=specifier=>{if(!specifier.startsWith('.'))return;const resolved=path.posix.normalize(path.posix.join(path.posix.dirname(file),specifier));assert.ok(runtime.has(resolved)||resolved.startsWith('dist/')&&existsSync(resolved),`${file} needs ${resolved}`);};
    const visit=node=>{
      if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))validate(node.moduleSpecifier.text);
      if(ts.isNewExpression(node)&&node.expression.getText(source)==='URL'&&node.arguments?.length===2&&ts.isStringLiteral(node.arguments[0])&&node.arguments[1].getText(source)==='import.meta.url'){
        const relative=node.arguments[0].text,resolved=path.posix.normalize(path.posix.join(path.posix.dirname(file),relative));
        if(existsSync(resolved)&&statSync(resolved).isFile())validate(relative);
      }
      ts.forEachChild(node,visit);
    };visit(source);
  }
});
