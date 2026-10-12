// One SQL statement makes each chunk atomic and retrying the desired state safe.
export async function setFavoritesBatch(pool,userId,itemIds,enabled) {
  if(!Array.isArray(itemIds)||!itemIds.length||itemIds.length>500||itemIds.some(id=>typeof id!=='string'||!id||id.length>256)||typeof enabled!=='boolean')
    throw Object.assign(new Error('每批请选择 1 到 500 项收藏'),{status:400});
  const ids=[...new Set(itemIds)];
  if(enabled)await pool.query('INSERT INTO user_favorites(profile_id,item_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',[userId,ids]);
  else await pool.query('DELETE FROM user_favorites WHERE profile_id=$1 AND item_id=ANY($2::text[])',[userId,ids]);
  return {success:true,itemIds:ids,enabled};
}
