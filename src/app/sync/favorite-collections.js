let favoriteCollections = [], favoriteCollectionOwner = '', activeFavoriteCollectionId = 'default', favoriteCollectionBusy = false;
function currentFavoriteCollection() {
    return favoriteCollectionOwner === currentUser ? favoriteCollections.find(collection=>collection.id===activeFavoriteCollectionId) || favoriteCollections[0] : null;
}
function activeFavoriteIds() { return currentFavoriteCollection()?.itemIds || favorites; }
function acceptFavoriteCollections(data,owner) {
    if(currentUser!==owner)return;
    if(!Array.isArray(data?.collections)||!Array.isArray(data?.favorites))throw new Error('收藏合集响应不完整，请重试');
    favoriteCollectionOwner=owner;favoriteCollections=data.collections;favorites=data.favorites;
    if(!favoriteCollections.some(collection=>collection.id===activeFavoriteCollectionId))activeFavoriteCollectionId='default';
    localStorage.setItem('nicokara-favorites',JSON.stringify(favorites));
}
async function loadFavoriteCollections(owner=currentUser) {
    if(!owner)return;
    if(cloud.getFavoriteCollections)acceptFavoriteCollections(await cloud.getFavoriteCollections(),owner);
    else if(currentUser===owner){favoriteCollectionOwner=owner;favoriteCollections=[{id:'default',name:'默认收藏夹',itemIds:[...favorites]}];}
}
function favoriteCollectionToolbar() {
    if(page!=='favorites')return '';
    const collections=favoriteCollectionOwner===currentUser?favoriteCollections:[],active=currentFavoriteCollection();
    return `<section class="favorite-collections" aria-label="收藏合集"><div class="favorite-collection-heading"><label>收藏合集<select data-favorite-collection aria-label="选择收藏合集">${collections.length?collections.map(collection=>`<option value="${esc(collection.id)}" ${active?.id===collection.id?'selected':''}>${esc(collection.name)}（${collection.itemIds.length}）</option>`).join(''):'<option>默认收藏夹</option>'}</select></label><button type="button" data-create-favorite-collection>新建合集</button></div><p>歌曲可收藏到多个合集，点击爱心管理归属；使用前移、后移调整本合集顺序。</p></section>`;
}
function collectionTrackItems(trackId) {
    const collection=currentFavoriteCollection();if(!collection)return [];
    const songVersions=versionsByTrack.get(trackId)||[],versionIds=new Set(songVersions.map(version=>version.id));
    const resources=new Set(songVersions.flatMap(version=>(videosByVersion.get(version.id)||[]).map(video=>video.id)));
    return collection.itemIds.filter(id=>id===trackId||versionIds.has(id)||resources.has(id));
}
function orderedFavoriteTracks() {
    const itemTracks=new Map(tracks.map(track=>[track.id,track.id]));
    versions.forEach(version=>itemTracks.set(version.id,version.trackId));
    videos.forEach(video=>{const trackId=itemTracks.get(video.songVersionId);if(trackId)itemTracks.set(video.id,trackId);});
    const groups=new Map();
    activeFavoriteIds().forEach(id=>{const trackId=itemTracks.get(id);if(!trackId)return;if(!groups.has(trackId))groups.set(trackId,[]);groups.get(trackId).push(id);});
    return groups;
}
function favoriteOrderControls(track) {
    if(page!=='favorites'||editMode||!currentFavoriteCollection())return '';
    return `<div class="favorite-song-tools"><span>合集顺序</span><button type="button" data-favorite-move="${esc(track.id)}" data-direction="up" aria-label="将 ${esc(track.title)} 前移" ${favoriteCollectionBusy?'disabled':''}>↑ 前移</button><button type="button" data-favorite-move="${esc(track.id)}" data-direction="down" aria-label="将 ${esc(track.title)} 后移" ${favoriteCollectionBusy?'disabled':''}>↓ 后移</button><button type="button" data-favorite-remove="${esc(track.id)}" ${favoriteCollectionBusy?'disabled':''}>移出本合集</button></div>`;
}
async function mutateFavoriteCollection(input) {
    if(favoriteCollectionBusy)throw new Error('正在保存收藏合集，请稍候');
    const owner=currentUser;
    favoriteWriteRevision++;
    favoriteCollectionBusy=true;
    try {
        if(!cloud.changeFavoriteCollections)throw new Error('收藏合集需要连接云端服务');
        const data=await cloud.changeFavoriteCollections(input);
        acceptFavoriteCollections(data,owner);
        return currentUser===owner;
    } finally { favoriteCollectionBusy=false; }
}
function showCreateFavoriteCollection(onCreated) {
    if(!requireUserLogin())return;
    const owner=currentUser,overlay=modal('<button type="button" data-auth-close class="auth-close">×</button><h2>新建收藏合集</h2><form><label>合集名称<input name="collectionName" required maxlength="40" autocomplete="off"></label><span class="auth-error" role="status"></span><button type="submit">创建合集</button></form>');
    const collectionId=crypto.randomUUID();
    overlay.querySelector('form').onsubmit=async event=>{
        event.preventDefault();const submit=event.currentTarget.querySelector('[type=submit]');submit.disabled=true;
        try {
            if(currentUser!==owner)return;
            if(!await mutateFavoriteCollection({action:'create',collectionId,name:event.currentTarget.elements.collectionName.value}))return;
            activeFavoriteCollectionId=collectionId;overlay.remove();render();onCreated?.(collectionId);
        }catch(error){if(overlay.isConnected)overlay.querySelector('.auth-error').textContent=error.message;}
        finally{submit.disabled=false;}
    };
    overlay.querySelector('input').focus();
}
async function showFavoriteCollectionPicker(itemIds) {
    if(!requireUserLogin())return;
    const ids=[...new Set(Array.isArray(itemIds)?itemIds:[itemIds])];
    if(!ids.length)return;
    const owner=currentUser;
    const overlay=modal('<button type="button" data-auth-close class="auth-close">×</button><h2>收藏到合集</h2><p role="status">正在读取收藏合集…</p>');
    try {
        await Promise.all([...favoriteWrites.values()].map(entry=>entry.promise));
        await loadFavoriteCollections(owner);if(!overlay.isConnected||currentUser!==owner)return;
        const bulk=ids.length>1;
        const content=document.createElement('form');
        content.innerHTML=`<p>${bulk?`将所选 ${ids.length} 项添加到一个或多个合集。`:'可选择多个合集；取消全部勾选可取消收藏。'}</p><fieldset class="favorite-collection-options"><legend>选择合集</legend>${favoriteCollections.map(collection=>`<label><input type="checkbox" name="collection" value="${esc(collection.id)}" ${!bulk&&(collection.itemIds.includes(ids[0])||(!favorites.includes(ids[0])&&collection.id==='default'))?'checked':''}><span>${esc(collection.name)}</span></label>`).join('')}</fieldset><span class="auth-error" role="status"></span><button type="submit">保存收藏</button><button type="button" class="auth-secondary" data-picker-create>新建合集</button><button type="button" class="auth-secondary" data-auth-close>取消</button>`;
        overlay.querySelector('p').replaceWith(content);
        content.querySelector('[data-picker-create]').onclick=()=>showCreateFavoriteCollection(()=>void showFavoriteCollectionPicker(ids));
        content.onsubmit=async event=>{
            event.preventDefault();const submit=content.querySelector('[type=submit]');submit.disabled=true;
            const collectionIds=[...content.querySelectorAll('[name=collection]:checked')].map(input=>input.value);
            try {
                if(currentUser!==owner)return;
                if(bulk&&!collectionIds.length)throw new Error('请选择至少一个合集');
                for(let offset=0;offset<ids.length;offset+=500){
                    if(currentUser!==owner)return;
                    if(!await mutateFavoriteCollection({action:'membership',itemIds:ids.slice(offset,offset+500),collectionIds,mode:bulk?'add':'replace'}))return;
                }
                overlay.remove();render();showEditNotice('收藏合集已保存');
            }catch(error){if(overlay.isConnected)content.querySelector('.auth-error').textContent=error.message;}
            finally{submit.disabled=false;}
        };
        content.querySelector('input')?.focus();
    }catch(error){if(overlay.isConnected)overlay.querySelector('p').textContent='读取失败：'+error.message;}
}
function bindFavoriteCollections() {
    root.querySelector('[data-create-favorite-collection]')?.addEventListener('click',()=>showCreateFavoriteCollection());
    root.querySelector('[data-favorite-collection]')?.addEventListener('change',event=>{activeFavoriteCollectionId=event.target.value;songPage=1;exitBatchSelection();render();});
    root.querySelectorAll('[data-favorite-move]').forEach(button=>button.onclick=async()=>{
        if(favoriteCollectionBusy)return;
        const id=button.dataset.favoriteMove;
        const groups=orderedFavoriteTracks(),ordered=[...groups.keys()];
        const index=ordered.indexOf(id),up=button.dataset.direction==='up';
        if(index<0||(up?index===0:index===ordered.length-1))return;
        const before=up?ordered[index-1]:ordered[index+2];
        button.disabled=true;
        try {if(await mutateFavoriteCollection({action:'move',collectionId:currentFavoriteCollection().id,itemIds:groups.get(id),beforeItemId:before?groups.get(before)[0]:null})){render();root.querySelector(`[data-favorite-move="${CSS.escape(id)}"][data-direction="${up?'up':'down'}"]`)?.focus({preventScroll:true});}}
        catch(error){showEditNotice(error.message);button.disabled=false;}
    });
    root.querySelectorAll('[data-favorite-remove]').forEach(button=>button.onclick=async()=>{
        if(favoriteCollectionBusy)return;
        button.disabled=true;
        try {if(await mutateFavoriteCollection({action:'remove',collectionId:currentFavoriteCollection().id,itemIds:collectionTrackItems(button.dataset.favoriteRemove)}))render();}
        catch(error){showEditNotice(error.message);button.disabled=false;}
    });
}
