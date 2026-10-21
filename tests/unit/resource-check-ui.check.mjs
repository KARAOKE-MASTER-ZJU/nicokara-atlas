import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../../src/app/tasks/resource-check.js',import.meta.url),'utf8');
function render(patch){
 const host={innerHTML:'',querySelectorAll:()=>[]};
 const context=vm.createContext({document:{querySelector:()=>host},esc:s=>String(s).replaceAll('<','&lt;'),dismissedTaskIds:()=>[],vocalTime:()=>'',updateTaskProgress:(host,key,markup)=>{host.innerHTML=markup;}});
 vm.runInContext(source,context);context.job={id:'j',status:'completed',total:2,checked:0,unavailable:0,failed:0,skipped:0,...patch};vm.runInContext('resourceCheckJobs=[job];displayResourceChecks()',context);return host.innerHTML;
}
test('all failed resource checks do not claim saved resource updates',()=>{
 const html=render({failed:2,last_error:'HTTP 412 <error>'});assert.match(html,/资源检查未成功/);assert.match(html,/检查失败/);assert.match(html,/均未更新/);assert.match(html,/HTTP 412 &lt;error>/);assert.doesNotMatch(html,/结果已保存，刷新页面查看|<small>待确认|<error>/);
});
test('partial success, full success, skips and cancellation have distinct accurate summaries',()=>{
 const partial=render({checked:1,failed:1});assert.match(partial,/资源检查部分完成/);assert.match(partial,/已保存 1 个/);assert.match(partial,/1 个检查失败的资源未更新/);
 const success=render({checked:2});assert.match(success,/资源检查完成/);assert.match(success,/已确认的检查结果已保存/);
 assert.match(render({skipped:2}),/所有资源均已跳过，资源未更新/);
 assert.match(render({status:'cancelled'}),/检查已停止，资源未更新/);
});
