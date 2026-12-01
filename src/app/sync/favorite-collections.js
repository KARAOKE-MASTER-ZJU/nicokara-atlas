let favoriteCollections = [], favoriteCollectionOwner = '', activeFavoriteCollectionId = 'default', favoriteCollectionBusy = false;
let favoriteOrderState = null;
const favoriteOrderAnimations = new WeakMap();
function favoriteOrderMotionDuration() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:180; }
function favoriteOrderActive() { return page==='favorites'&&!editMode&&favoriteOrderState?.owner===currentUser&&favoriteOrderState?.collectionId===currentFavoriteCollection()?.id; }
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
    const ordering = favoriteOrderActive();
    const options = collections.length ? collections : [{id: 'default', name: '默认收藏夹', itemIds: favorites}];
    return `<section class="favorite-collections" aria-label="收藏合集">
      <div class="favorite-collection-heading">
        <div class="favorite-collection-tabs tablist" role="tablist" aria-label="收藏合集">
          ${options.map((collection, index) => {
                const selected = active ? active.id === collection.id : index === 0;
                return `<button type="button" id="favorite-tab-${index}" role="tab" data-favorite-collection="${esc(collection.id)}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" ${ordering && !selected ? 'disabled' : ''}>${esc(collection.name)} <small>${collection.itemIds.length}</small></button>`;
            }).join('')}
        </div>
        <div class="favorite-collection-actions">
          <button type="button" data-create-favorite-collection ${ordering ? 'disabled' : ''}>＋ 新建合集</button>
          <button type="button" class="primary-button" data-queue-collection ${ordering || AtlasKtv.isBatchRunning() || !activeFavoriteIds().length ? 'disabled' : ''}>全部点歌</button>
        </div>
      </div>
    </section>`;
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
    if(!favoriteOrderActive())return '';
    const number=favoriteOrderState.numbers.get(track.id)||'';
    const rank = favoriteOrderState.order.indexOf(track.id);
    return `<div class="favorite-order-controls"><button type="button" class="favorite-order-handle" data-favorite-drag="${esc(track.id)}" aria-label="拖动调整 ${esc(track.title)} 的顺序" title="拖动排序，也可使用上下方向键" ${favoriteCollectionBusy?'disabled':''}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M5 12h14M5 18h14"/></svg></button><input type="text" inputmode="numeric" autocomplete="off" class="favorite-order-number" data-favorite-order-number="${esc(track.id)}" aria-label="${esc(track.title)} 的排序编号" value="${esc(number)}" ${favoriteCollectionBusy?'disabled':''}><span class="favorite-order-steps">
      <button type="button" class="icon-button" data-favorite-step="-1" aria-label="上移 ${esc(track.title)}" ${favoriteCollectionBusy || rank <= 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="icon-button" data-favorite-step="1" aria-label="下移 ${esc(track.title)}" ${favoriteCollectionBusy || rank >= favoriteOrderState.order.length - 1 ? 'disabled' : ''}>↓</button>
    </span></div>`;
}
function favoriteViewTrackOrder() { return favoriteOrderActive()?favoriteOrderState.order:[...orderedFavoriteTracks().keys()]; }
function planFavoriteManualOrder(original,numbers) {
    const assigned=[],known=new Set(original),used=new Set();
    for(const [id,raw] of numbers){
        if(!known.has(id))continue;
        if(!/^[1-9]\d*$/.test(String(raw))||Number(raw)>original.length)throw Error(`编号应为 1 到 ${original.length} 的整数`);
        if(used.has(Number(raw)))throw Error(`编号 ${Number(raw)} 重复，请使用不同编号`);
        used.add(Number(raw));
        assigned.push({id,number:Number(raw)});
    }
    assigned.sort((a,b)=>a.number-b.number);
    const selected=new Set(assigned.map(item=>item.id));
    return [...assigned.map(item=>item.id),...original.filter(id=>!selected.has(id))];
}
function moveFavoriteOrder(order,id,target,after=false) {
    if(id===target||!order.includes(id)||!order.includes(target))return [...order];
    const next=order.filter(item=>item!==id),index=next.indexOf(target)+(after?1:0);next.splice(index,0,id);return next;
}
function syncFavoriteOrderUi() {
    if(!favoriteOrderActive())return;
    const state=favoriteOrderState,ranks=new Map(state.order.map((id,index)=>[id,index]));
    const list=root.querySelector('.results-list'),cards=[...list.querySelectorAll(':scope > .track-card')].sort((a,b)=>ranks.get(a.dataset.trackId)-ranks.get(b.dataset.trackId));
    const changed=cards.some((card,index)=>list.children[index]!==card),duration=favoriteOrderMotionDuration();
    const before=changed?new Map(cards.map(card=>[card,card.getBoundingClientRect()])):null;
    if(changed)cards.forEach(card=>favoriteOrderAnimations.get(card)?.cancel());
    const focused=document.activeElement,start=focused?.selectionStart,end=focused?.selectionEnd;
    cards.forEach((card,index)=>{const before=list.children[index];if(before!==card){if(list.moveBefore)list.moveBefore(card,before||null);else list.insertBefore(card,before||null);}});
    if(changed&&duration)cards.forEach(card=>{
        if(card.classList.contains('favorite-drag-source'))return;
        const offset=before.get(card).top-card.getBoundingClientRect().top;
        if(Math.abs(offset)>.5)favoriteOrderAnimations.set(card,card.animate([{transform:`translateY(${offset}px)`},{transform:'translateY(0)'}],{duration,easing:'cubic-bezier(.2,.8,.2,1)'}));
    });
    if(focused?.isConnected&&document.activeElement!==focused){focused.focus({preventScroll:true});if(start!=null)focused.setSelectionRange(start,end);}
    root.querySelectorAll('[data-favorite-order-number]').forEach(input=>{
        input.value=state.numbers.get(input.dataset.favoriteOrderNumber)||'';
        input.setAttribute('aria-invalid',String(!!state.error&&!!input.value));
    });
    root.querySelectorAll('[data-favorite-step]').forEach(button => {
        const index = ranks.get(button.closest('.track-card').dataset.trackId);
        button.disabled = favoriteCollectionBusy || !state.order[index + Number(button.dataset.favoriteStep)];
    });
    const status=root.querySelector('[data-favorite-order-status]');
    if(status){status.textContent=state.error||state.saveError||'';status.hidden=!status.textContent;}
    const save=root.querySelector('[data-favorite-order-toggle]');if(save)save.disabled=favoriteCollectionBusy||!!state.error;
}
function setupFavoriteOrderTools(tools,batchButton) {
    if(page!=='favorites'||editMode||!currentFavoriteCollection())return;
    const actions = root.querySelector('.favorite-collection-actions'), queue = actions?.querySelector('[data-queue-collection]');
    if (!queue) return;
    const active=favoriteOrderActive(),button=document.createElement('button');button.type='button';button.dataset.favoriteOrderToggle='';button.className=active?'favorite-order-save':'';
    button.textContent=active?'保存顺序':'调整顺序';button.setAttribute('aria-pressed',String(active));button.disabled=favoriteCollectionBusy||(!active&&orderedFavoriteTracks().size<2);
    actions.insertBefore(button,queue);
    button.onclick=async()=>{
        if(!favoriteOrderActive()){
            const groups=orderedFavoriteTracks(),order=[...groups.keys()];
            favoriteOrderState={owner:currentUser,collectionId:currentFavoriteCollection().id,baseItemIds:[...currentFavoriteCollection().itemIds],groups,baseOrder:order,order:[...order],numbers:new Map(),error:'',expanded:[...expandedVideos]};
            exitBatchSelection();expandedVideos=[];render();root.querySelector('[data-favorite-order-toggle]')?.focus({preventScroll:true});return;
        }
        const state=favoriteOrderState;if(state.error||favoriteCollectionBusy)return;
        const known=state.order.flatMap(id=>state.groups.get(id)||[]),included=new Set(known),itemIds=[...known,...state.baseItemIds.filter(id=>!included.has(id))];
        button.disabled=true;root.querySelectorAll('[data-favorite-drag],[data-favorite-order-number],[data-favorite-order-cancel],[data-favorite-step]').forEach(control=>control.disabled=true);
        try{
            if(await mutateFavoriteCollection({action:'reorder',collectionId:state.collectionId,baseItemIds:state.baseItemIds,itemIds})){
                favoriteOrderState=null;expandedVideos=state.expanded;songPage=1;render();showEditNotice('合集顺序已保存');
            }
        }catch(error){state.saveError=error.message;render();}
    };
    if(!active)return;
    batchButton.disabled=true;
    tools.querySelector('[data-expand-all]')?.setAttribute('disabled','');
    const cancel=document.createElement('button');cancel.type='button';cancel.dataset.favoriteOrderCancel='';cancel.textContent='取消';cancel.disabled=favoriteCollectionBusy;
    cancel.onclick=()=>{expandedVideos=favoriteOrderState.expanded;favoriteOrderState=null;render();};actions.insertBefore(cancel,queue);
    const status=document.createElement('span');status.className='favorite-order-error';status.dataset.favoriteOrderStatus='';status.setAttribute('role','alert');status.hidden=true;actions.parentElement.after(status);
}
function bindFavoriteOrderControls() {
    if(!favoriteOrderActive())return;
    root.querySelectorAll('[data-favorite-order-number]').forEach(input=>input.oninput=()=>{
        const state=favoriteOrderState,id=input.dataset.favoriteOrderNumber;
        state.saveError='';
        if(input.value.trim())state.numbers.set(id,input.value.trim());else state.numbers.delete(id);
        try{state.order=planFavoriteManualOrder(state.baseOrder,state.numbers);state.error='';}catch(error){state.error=error.message;}
        syncFavoriteOrderUi();
    });
    const move = (id, target, after) => {
        const state = favoriteOrderState, next = moveFavoriteOrder(state.order, id, target, after);
        if (next.every((item,index) => item === state.order[index])) return;
        state.numbers.clear(); state.error = ''; state.saveError = '';
        state.order = next; state.baseOrder = [...next];
        syncFavoriteOrderUi();
    };
    root.querySelectorAll('[data-favorite-step]').forEach(button => button.onclick = () => {
        const id = button.closest('.track-card').dataset.trackId, order = favoriteOrderState.order, step = Number(button.dataset.favoriteStep);
        const target = order[order.indexOf(id) + step];
        if (target) move(id, target, step > 0);
        if (button.disabled) button.closest('.favorite-order-controls').querySelector('[data-favorite-drag]').focus({preventScroll: true});
    });
    root.querySelectorAll('[data-favorite-drag]').forEach(handle=>{
        const id=handle.dataset.favoriteDrag;
        handle.onkeydown=event=>{
            if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
            event.preventDefault();const order=favoriteOrderState.order,index=order.indexOf(id),up=event.key==='ArrowUp'||event.key==='Home',target=event.key==='Home'?order[0]:event.key==='End'?order.at(-1):order[index+(up?-1:1)];
            if(target)move(id,target,!up);
        };
        let drag=null,frame=null;
        const lift=()=>{
            const card=handle.closest('.track-card'),rect=card.getBoundingClientRect(),preview=card.cloneNode(true);
            preview.className='favorite-drag-preview favorite-order-card';preview.setAttribute('aria-hidden','true');preview.inert=true;
            for(const element of [preview,...preview.querySelectorAll('*')])for(const name of element.getAttributeNames())if(name==='id'||name.startsWith('data-'))element.removeAttribute(name);
            Object.assign(preview.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
            drag.rect=rect;drag.preview=preview;drag.card=card;
            card.classList.add('favorite-drag-source');document.body.classList.add('favorite-order-dragging');document.body.append(preview);
            if(favoriteOrderMotionDuration())preview.animate([{opacity:.65},{opacity:1}],{duration:120,easing:'ease-out'});
        };
        const hit=()=>{
            if(!drag?.started)return;
            if(!favoriteOrderActive()||!handle.isConnected){finish();return;}
            const scale=favoriteOrderMotionDuration()?1.015:1;
            drag.preview.style.transform=`translate3d(${Math.max(-12,Math.min(12,drag.x-drag.startX))}px,${drag.y-drag.startY}px,0) scale(${scale})`;
            for(const card of root.querySelectorAll('.results-list > .track-card')){
                if(card===drag.card)continue;
                const rect=card.getBoundingClientRect(),translation=new DOMMatrixReadOnly(getComputedStyle(card).transform).m42,top=rect.top-translation;
                if(drag.y>=top&&drag.y<=top+rect.height&&drag.x>=rect.left-24&&drag.x<=rect.right+24){move(id,card.dataset.trackId,drag.y>top+rect.height/2);break;}
            }
            const edge=72,delta=drag.y<edge?-12:drag.y>innerHeight-edge?12:0;
            if(delta)window.scrollBy(0,delta);
            frame=requestAnimationFrame(hit);
        };
        handle.onpointerdown=event=>{
            if(event.button!==0||favoriteCollectionBusy)return;
            event.preventDefault();handle.focus({preventScroll:true});handle.setPointerCapture(event.pointerId);
            drag={x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,started:false};
        };
        handle.onpointermove=event=>{
            if(!drag)return;drag.x=event.clientX;drag.y=event.clientY;
            if(!drag.started&&Math.abs(drag.y-drag.startY)>5){drag.started=true;lift();frame=requestAnimationFrame(hit);}
        };
        const finish=()=>{
            if(frame)cancelAnimationFrame(frame);frame=null;
            const dropped=drag;drag=null;document.body.classList.remove('favorite-order-dragging');
            if(!dropped?.preview)return;
            const cleanup=()=>{dropped.preview.remove();dropped.card.classList.remove('favorite-drag-source');};
            const duration=favoriteOrderMotionDuration();
            if(!duration||!dropped.card.isConnected){cleanup();return;}
            const target=dropped.card.getBoundingClientRect();
            const animation=dropped.preview.animate([{transform:dropped.preview.style.transform},{transform:`translate3d(${target.left-dropped.rect.left}px,${target.top-dropped.rect.top}px,0) scale(1)`}],{duration,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
            animation.finished.then(cleanup,cleanup);
        };
        handle.onpointerup=finish;handle.onpointercancel=finish;handle.onlostpointercapture=finish;
    });
    syncFavoriteOrderUi();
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
    const owner=currentUser,overlay=modal('新建收藏合集', '<label>合集名称<input name="collectionName" required maxlength="40" autocomplete="off"></label><span class="auth-error" role="status"></span>', {
        form: true,
        initialFocus: '[name="collectionName"]',
        actions: '<button type="button" data-auth-close>取消</button><button type="submit">创建合集</button>'
    });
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
}
async function showFavoriteCollectionPicker(itemIds) {
    if(!requireUserLogin())return;
    const ids=[...new Set(Array.isArray(itemIds)?itemIds:[itemIds])];
    if(!ids.length)return;
    const owner=currentUser;
    const overlay=modal('收藏到合集', '<p role="status">正在读取收藏合集…</p>', {
        form: true,
        actions: '<button type="button" class="text-button dialog-leading" data-picker-create>新建合集</button><button type="button" data-auth-close>取消</button><button type="submit">保存收藏</button>'
    });
    const content=overlay.querySelector('form'), body=content.querySelector('.dialog-body'), footer=content.querySelector('.dialog-foot');
    footer.hidden=true;
    try {
        await Promise.all([...favoriteWrites.values()].map(entry=>entry.promise));
        await loadFavoriteCollections(owner);if(!overlay.isConnected||currentUser!==owner)return;
        const bulk=ids.length>1;
        body.innerHTML=`
          <p class="dialog-hint">${bulk?`将所选 ${ids.length} 项添加到一个或多个合集。`:'可多选，取消全部勾选即取消收藏。'}</p>
          <fieldset class="favorite-collection-options"><legend>选择合集</legend>
          ${favoriteCollections.map(collection=>`<label><input type="checkbox" name="collection" value="${esc(collection.id)}" ${!bulk&&(collection.itemIds.includes(ids[0])||(!favorites.includes(ids[0])&&collection.id==='default'))?'checked':''}><span>${esc(collection.name)}</span></label>`).join('')}
          </fieldset><span class="auth-error" role="status"></span>`;
        footer.hidden=false;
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
    }catch(error){if(overlay.isConnected)body.querySelector('p').textContent='读取失败：'+error.message;}
}
function bindFavoriteCollections() {
    root.querySelector('[data-create-favorite-collection]')?.addEventListener('click', () => showCreateFavoriteCollection());
    const tablist = root.querySelector('.favorite-collection-tabs');
    if (tablist) {
        bindTabKeys(tablist);
        tablist.querySelectorAll('[data-favorite-collection]').forEach(button => button.onclick = () => {
            if (favoriteOrderActive() || button.getAttribute('aria-selected') === 'true') { focusTab(button); return; }
            const id = button.dataset.favoriteCollection;
            activeFavoriteCollectionId = id;
            songPage = 1; exitBatchSelection(); render();
            focusTab([...root.querySelectorAll('[data-favorite-collection]')].find(tab => tab.dataset.favoriteCollection === id));
        });
    }
    const queue = root.querySelector('[data-queue-collection]');
    if (queue) queue.onclick = () => void AtlasKtv.batchAdd(favoriteResults(filterSongEntries([], '')), true);
    bindFavoriteOrderControls();
}
