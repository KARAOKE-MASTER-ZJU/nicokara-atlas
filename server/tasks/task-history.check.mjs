import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteFinishedTasks} from './task-history.mjs';
import {createApi} from '../../tests/helpers/server-api.mjs';

test('task deletion rejects unknown tables and invalid IDs before querying',async()=>{
 const pool={query(){throw Error('Unexpected query');}};
 for(const [kind,ids] of [['unknown',['a']],['resource',[]],['check',[null]],['vocal',['x'.repeat(201)]]])await assert.rejects(deleteFinishedTasks(pool,kind,ids),error=>error.status===400);
});
test('all task delete endpoints require authentication',async()=>{
 const api=createApi({query:async()=>({rows:[]})});
 for(const route of ['resource-jobs','resource-checks','vocal-jobs'])assert.equal((await api(new Request('https://test.local/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dismiss',ids:['old']})}))).status,401);
});
