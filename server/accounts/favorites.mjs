import {setDefaultFavorites} from './favorite-collections.mjs';
// Each chunk updates both the compatibility list and collection membership atomically.
export async function setFavoritesBatch(pool,userId,itemIds,enabled) {
  if(!Array.isArray(itemIds)||!itemIds.length||itemIds.length>500||itemIds.some(id=>typeof id!=='string'||!id||id.length>256)||typeof enabled!=='boolean')
    throw Object.assign(new Error('每批请选择 1 到 500 项收藏'),{status:400});
  const ids=[...new Set(itemIds)];
  return setDefaultFavorites(pool,userId,ids,enabled);
}
