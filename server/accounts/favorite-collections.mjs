import {transaction} from '../db/database.mjs';

export const favoriteCollectionSchema = `CREATE TABLE IF NOT EXISTS user_favorite_collections (
 profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
 id text NOT NULL, name text NOT NULL, item_ids jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(profile_id,id));`;
const fail = message => Object.assign(new Error(message),{status:400});
const collectionId = id => typeof id === 'string' && /^(?:default|[0-9a-f-]{36})$/i.test(id);
function validItems(ids) {
 if (!Array.isArray(ids) || !ids.length || ids.length>500 || ids.some(id=>typeof id!=='string'||!id||id.length>256)) throw fail('每次请选择 1 到 500 项收藏');
 return [...new Set(ids)];
}
async function initialize(client,owner) {
 // Lock per account so membership edits, ordering and legacy heart writes agree.
 await client.query('SELECT id FROM profiles WHERE id=$1 FOR UPDATE',[owner]);
 await client.query(`INSERT INTO user_favorite_collections(profile_id,id,name,item_ids)
 SELECT $1,'default','默认收藏夹',COALESCE(jsonb_agg(item_id ORDER BY created_at,item_id),'[]'::jsonb)
 FROM user_favorites WHERE profile_id=$1 ON CONFLICT DO NOTHING`,[owner]);
 return (await client.query('SELECT id,name,item_ids FROM user_favorite_collections WHERE profile_id=$1 ORDER BY (id=\'default\') DESC,created_at,id',[owner])).rows.map(row=>({id:row.id,name:row.name,itemIds:row.item_ids}));
}
async function writeItems(client,owner,collection,items) {
 await client.query('UPDATE user_favorite_collections SET item_ids=$3 WHERE profile_id=$1 AND id=$2',[owner,collection.id,JSON.stringify(items)]);
 collection.itemIds=items;
}
function snapshot(collections) { return {collections,favorites:[...new Set(collections.flatMap(collection=>collection.itemIds))]}; }
export async function listFavoriteCollections(pool,owner) {
 return transaction(pool,async client=>snapshot(await initialize(client,owner)));
}
export async function setDefaultFavorites(pool,owner,itemIds,enabled) {
 const ids=validItems(itemIds);
 if(typeof enabled!=='boolean')throw fail('收藏参数格式不正确');
 return transaction(pool,async client=>{
  const collections=await initialize(client,owner),selected=new Set(ids);
  if(enabled) {
   await client.query('INSERT INTO user_favorites(profile_id,item_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',[owner,ids]);
   const assigned=new Set(collections.flatMap(collection=>collection.itemIds)),target=collections.find(collection=>collection.id==='default');
   await writeItems(client,owner,target,[...target.itemIds,...ids.filter(id=>!assigned.has(id))]);
  } else {
   await client.query('DELETE FROM user_favorites WHERE profile_id=$1 AND item_id=ANY($2::text[])',[owner,ids]);
   for(const collection of collections) if(collection.itemIds.some(id=>selected.has(id))) await writeItems(client,owner,collection,collection.itemIds.filter(id=>!selected.has(id)));
  }
  return {success:true,itemIds:ids,enabled};
 });
}
export async function changeFavoriteCollections(pool,owner,input) {
 if(!input || !['create','membership','move','reorder','remove','rename','delete'].includes(input.action))throw fail('合集操作无效');
 if(input.action==='reorder'){
  const valid=ids=>Array.isArray(ids)&&ids.length<=50000&&ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=256)&&new Set(ids).size===ids.length;
  if(!valid(input.itemIds)||!valid(input.baseItemIds))throw fail('合集排序参数无效');
  const original=new Set(input.baseItemIds);
  if(input.itemIds.length!==input.baseItemIds.length||input.itemIds.some(id=>!original.has(id)))throw fail('合集排序参数无效');
 }
 const ids=['membership','move','remove'].includes(input.action)?validItems(input.itemIds):[];
 if(input.action==='membership' && (!Array.isArray(input.collectionIds)||input.collectionIds.length>100||input.collectionIds.some(id=>!collectionId(id))||!['replace','add'].includes(input.mode)))throw fail('请选择有效的收藏合集');
 if(['create','rename'].includes(input.action) && (typeof input.name!=='string'||![...input.name.trim()].length||[...input.name.trim()].length>40||/[\u0000-\u001f\u007f]/.test(input.name)))throw fail('合集名称应为 1 到 40 个字符');
 if(input.action!=='membership' && !collectionId(input.collectionId))throw fail('合集编号无效');
 return transaction(pool,async client=>{
  const collections=await initialize(client,owner),target=collections.find(collection=>collection.id===input.collectionId);
  if(input.action==='create') {
   if(input.collectionId==='default'||collections.some(collection=>collection.name===input.name.trim()&&collection.id!==input.collectionId))throw fail('已有同名合集');
   if(target){if(target.name!==input.name.trim())throw fail('合集编号已被使用');return snapshot(collections);}
   if(collections.length>=100)throw fail('最多创建 100 个合集');
   await client.query('INSERT INTO user_favorite_collections(profile_id,id,name) VALUES($1,$2,$3)',[owner,input.collectionId,input.name.trim()]);
   collections.push({id:input.collectionId,name:input.name.trim(),itemIds:[]});
  } else if(input.action==='membership') {
   const chosen=new Set(input.collectionIds),selected=new Set(ids);
   if([...chosen].some(id=>!collections.some(collection=>collection.id===id)))throw fail('合集不存在，请刷新重试');
   for(const collection of collections) {
    const items=chosen.has(collection.id)?[...collection.itemIds,...ids.filter(id=>!collection.itemIds.includes(id))]:input.mode==='replace'?collection.itemIds.filter(id=>!selected.has(id)):collection.itemIds;
    if(JSON.stringify(items)!==JSON.stringify(collection.itemIds))await writeItems(client,owner,collection,items);
   }
   const remaining=new Set(collections.flatMap(collection=>collection.itemIds));
   const added=ids.filter(id=>remaining.has(id)),removed=ids.filter(id=>!remaining.has(id));
   if(added.length)await client.query('INSERT INTO user_favorites(profile_id,item_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',[owner,added]);
   if(removed.length)await client.query('DELETE FROM user_favorites WHERE profile_id=$1 AND item_id=ANY($2::text[])',[owner,removed]);
  } else {
   if(!target)throw fail('合集不存在，请刷新重试');
   if(input.action==='reorder') {
    if(JSON.stringify(target.itemIds)===JSON.stringify(input.itemIds))return snapshot(collections);
    if(JSON.stringify(target.itemIds)!==JSON.stringify(input.baseItemIds))throw Object.assign(Error('合集内容或顺序已变化，请取消调整后重试'),{status:409});
    await writeItems(client,owner,target,input.itemIds);
   } else if(input.action==='move') {
    const selected=new Set(ids);
    if(ids.some(id=>!target.itemIds.includes(id))||(input.beforeItemId!==null&&(!target.itemIds.includes(input.beforeItemId)||selected.has(input.beforeItemId))))throw fail('合集内容已变化，请刷新重试');
    const items=target.itemIds.filter(id=>!selected.has(id)),index=input.beforeItemId===null?items.length:items.indexOf(input.beforeItemId);
    items.splice(index,0,...target.itemIds.filter(id=>selected.has(id)));
    await writeItems(client,owner,target,items);
   } else if(input.action==='rename') {
    if(target.id==='default')throw fail('默认收藏夹不能改名');
    if(collections.some(collection=>collection.id!==target.id&&collection.name===input.name.trim()))throw fail('已有同名合集');
    await client.query('UPDATE user_favorite_collections SET name=$3 WHERE profile_id=$1 AND id=$2',[owner,target.id,input.name.trim()]);target.name=input.name.trim();
   } else {
    if(input.action==='delete'&&target.id==='default')throw fail('默认收藏夹不能删除');
    const selected=new Set(input.action==='delete'?target.itemIds:ids),removed=target.itemIds.filter(id=>selected.has(id));
    await writeItems(client,owner,target,target.itemIds.filter(id=>!selected.has(id)));
    if(input.action==='delete') {
     // Preserve the songs of a removed collection in the default folder.
     const fallback=collections.find(collection=>collection.id==='default'),assigned=new Set(collections.flatMap(collection=>collection.itemIds));
     await writeItems(client,owner,fallback,[...fallback.itemIds,...removed.filter(id=>!assigned.has(id))]);
     await client.query('DELETE FROM user_favorite_collections WHERE profile_id=$1 AND id=$2',[owner,target.id]);collections.splice(collections.indexOf(target),1);
    } else {
     const assigned=new Set(collections.flatMap(collection=>collection.itemIds)),unassigned=removed.filter(id=>!assigned.has(id));
     if(unassigned.length)await client.query('DELETE FROM user_favorites WHERE profile_id=$1 AND item_id=ANY($2::text[])',[owner,unassigned]);
    }
   }
  }
  return snapshot(collections);
 });
}
