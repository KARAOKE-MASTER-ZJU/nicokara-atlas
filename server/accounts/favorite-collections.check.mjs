import test from 'node:test';
import assert from 'node:assert/strict';
import {changeFavoriteCollections,setDefaultFavorites} from './favorite-collections.mjs';
import {createApi} from '../../tests/helpers/server-api.mjs';

test('invalid collection requests cannot begin database work',async()=>{
 const pool={connect(){throw Error('Unexpected database access');}},collectionId='11111111-1111-4111-8111-111111111111';
 for(const input of [null,{action:'unknown'},{action:'create',collectionId,name:' '},{action:'create',collectionId,name:'x'.repeat(41)},{action:'create',collectionId,name:'bad\nname'},{action:'membership',itemIds:[],collectionIds:['default'],mode:'replace'},{action:'membership',itemIds:['song'],collectionIds:['another-account'],mode:'replace'},{action:'membership',itemIds:['song'],collectionIds:['default'],mode:'all'},{action:'move',itemIds:['song'],collectionId:'invalid'}])
  await assert.rejects(changeFavoriteCollections(pool,'owner',input),error=>error.status===400);
 await assert.rejects(setDefaultFavorites(pool,'owner',['song'],'true'),error=>error.status===400);
 for(const input of [
  {action:'reorder',collectionId,itemIds:['a','a'],baseItemIds:['a','b']},
  {action:'reorder',collectionId,itemIds:['a'],baseItemIds:['a','b']},
  {action:'reorder',collectionId,itemIds:['other'],baseItemIds:['a']},
  {action:'reorder',collectionId,itemIds:['a']},
 ])await assert.rejects(changeFavoriteCollections(pool,'owner',input),error=>error.status===400);
});
test('collection API requires the session owner and rejects cross-site writes',async()=>{
 const api=createApi({query(){throw Error('Unexpected database access');}});
 assert.equal((await api(new Request('https://atlas.test/api/favorite-collections'))).status,401);
 const response=await api(new Request('https://atlas.test/api/favorite-collections',{method:'POST',headers:{Origin:'https://evil.test','Content-Type':'application/json'},body:JSON.stringify({action:'create',name:'Private',username:'Other'})}));
 assert.equal(response.status,403);
});
