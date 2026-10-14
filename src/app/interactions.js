// Browser application: interactions. See src/app/README.md.
function showEditNotice(message) { document.querySelector('.edit-notice')?.remove(); const notice = document.createElement('div'); notice.className = 'edit-notice'; notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite'); document.body.appendChild(notice); notice.textContent = message; setTimeout(() => notice.remove(), 2400); }

const bilibiliShareSource = 'f24ffc9e4564ac2b880b273e635c6610';

function fullVideoShareText(title, url) { let shareUrl = url; try {
    const parsed = new URL(url);
    if (parsed.hostname === 'bilibili.com' || parsed.hostname.endsWith('.bilibili.com')) {
        parsed.searchParams.delete('share_source');
        parsed.searchParams.delete('vd_source');
        parsed.searchParams.append('share_source', 'copy_web');
        parsed.searchParams.append('vd_source', bilibiliShareSource);
        shareUrl = parsed.toString();
    }
}
catch { } return `【${title}】 ${shareUrl}`; }

async function copyVideoLink(title, url) { const text = fullVideoShareText(title, url); let copied = false; try {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
    }
}
catch { } if (!copied) {
    const input = document.createElement('textarea');
    input.value = text;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    try {
        copied = document.execCommand('copy');
    }
    catch { }
    input.remove();
} showEditNotice(copied ? '已复制完整视频分享文本' : '复制失败，请手动复制'); }

async function copyPlainLink(url) { let copied = false; try {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
    }
}
catch { } if (!copied) {
    const input = document.createElement('textarea');
    input.value = url;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    try {
        copied = document.execCommand('copy');
    }
    catch { }
    input.remove();
} showEditNotice(copied ? '已复制链接' : '复制失败，请手动复制'); }

function bindCopyButtons() { document.querySelectorAll('[data-copy-video]').forEach(button => button.onclick = event => { event.preventDefault(); event.stopPropagation(); copyVideoLink(button.dataset.copyTitle, button.dataset.copyVideo); }); document.querySelectorAll('[data-copy-resource]').forEach(button => button.onclick = event => { event.preventDefault(); event.stopPropagation(); copyPlainLink(button.dataset.copyResource); }); document.querySelector('[data-cancel-edit]')?.addEventListener('click', cancelEditChanges); document.querySelector('[data-save-edit]')?.addEventListener('click', saveEditChanges); document.querySelector('[data-page-size]')?.addEventListener('change', event => { pageSize = Number(event.target.value); localStorage.setItem('nicokara-page-size', String(pageSize)); songPage = 1; expandedVideos = []; render(); }); document.querySelector('[data-expand-all]')?.addEventListener('click', () => { const ids = [...document.querySelectorAll('[data-toggle-resources]')].map(button => button.dataset.toggleResources), allExpanded = ids.length && ids.every(id => expandedVideos.includes(id)); expandedVideos = allExpanded ? expandedVideos.filter(id => !ids.includes(id)) : [...new Set([...expandedVideos, ...ids])]; refreshResourceCards(ids); }); bindAdminWorkspace(); }

function bindNewMarkers() {}

function bindEditEnhancements() { bindSidebarTagEditing(); bindSongNameEditing(); const undoButton = document.querySelector('[data-undo-edit]'); if (undoButton) { undoButton.disabled = !editUndoHistory.length || researching; undoButton.addEventListener('click', undoEditOperation); } if (!editMode)
    return; document.querySelector('[data-new-custom-scope]')?.remove(); document.querySelector('[data-create-custom-tag]')?.addEventListener('click', () => { const input = document.querySelector('[data-new-custom-tag]'), name = input?.value.trim(); if (!name) {
    input?.focus();
    showEditNotice('请输入标签名称');
    return;
} const existing = tags.find(item => norm(item.name) === norm(name)); if (existing) {
    showEditNotice('该标签已经存在');
    return;
} const created = { id: `custom-${Date.now()}-${tags.length}`, name, scope: 'custom', userEdited: true }; tags.push(created); newCustomTagIds.push(created.id); const place=tagPlacement(created),peers=tags.filter(t=>tagPlacement(t).scope===place.scope&&tagPlacement(t).group===place.group).sort(compareSidebarTags);tagGroupPages.set(place.scope+':'+place.group,Math.floor(peers.findIndex(t=>t.id===created.id)/10)+1);render(); showEditNotice(`已创建“${name}”，可拖到歌曲或视频上`); }); }

function applyVideoTag(videoId, id) { if(id.startsWith('uploader-')) return; if (id === 'pending-review' && !videos.find(video => video.id === videoId)?.reviewEligible) { showEditNotice('待审核标签只能用于新加入的资源'); return; } const video = videos.find(v => v.id === videoId), target = tag(id); if (!video) {
    showEditNotice('没有找到目标视频');
    return;
} if (!target || !['video', 'custom'].includes(target.scope)) {
    showEditNotice('该标签不能添加到视频资源');
    return;
} const next = window.NicokaraVocalTags.addExclusiveVideoTag(video.tagIds, id); if (JSON.stringify(next) === JSON.stringify(video.tagIds)) {
    showEditNotice('该视频已经有此标签');
    return;
} video.tagIds = next; persistLibrary(); rebuildIndexes(); render(); showEditNotice('标签已添加'); }

function removeVideoTag(videoId, id) { if(id.startsWith('uploader-')) return; const video = videos.find(v => v.id === videoId); if (!video)
    return; video.tagIds = video.tagIds.filter(tagId => tagId !== id); persistLibrary(); rebuildIndexes(); render(); }

function deleteVideo(videoId) { const index = videos.findIndex(v => v.id === videoId); if (index >= 0)
    videos.splice(index, 1); persistLibrary(); rebuildIndexes(); render(); }

function bindEditModeDnD() {
    if (!editMode) return;
    const clearDropHints = () => document.querySelectorAll('.drag-over, .tag-drop-preview').forEach(el => el.classList.remove('drag-over','tag-drop-preview'));
    const showDropHints = el => {
        clearDropHints();
        const affected=droppedTagTargets(el.dataset.dropVideo||el.dataset.dropTrack,draggedTagId,el.hasAttribute('data-drop-video')?'video':'track');
        const songIds=new Set(affected.filter(item=>tracks.includes(item)).map(item=>item.id));
        for(const item of affected.filter(item=>versions.includes(item)))songIds.add(item.trackId);
        const videoIds=new Set(affected.filter(item=>videos.includes(item)).map(item=>item.id));
        document.querySelectorAll('[data-drop-track], [data-drop-video]').forEach(target=>{
            if(target.hasAttribute('data-drop-video')?videoIds.has(target.dataset.dropVideo):songIds.has(target.dataset.dropTrack))target.classList.add('tag-drop-preview');
        });
        el.classList.add('drag-over');
    };
    document.querySelectorAll('[data-drag-tag]').forEach(el => {
        el.addEventListener('dragstart', event => {
            draggedTagId = el.dataset.dragTag;
            event.dataTransfer.setData('text/plain', draggedTagId);
            event.dataTransfer.effectAllowed = 'copyMove';
            el.classList.add('dragging');
        });
        el.addEventListener('dragend', () => { el.classList.remove('dragging'); clearDropHints(); draggedTagId = ''; });
    });
    document.querySelectorAll('[data-drop-track], [data-drop-video]').forEach(el => {
        el.addEventListener('dragover', event => {
            if (!draggedTagId || !tag(draggedTagId)) return;
            event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
            showDropHints(el);
        });
        el.addEventListener('dragleave', event => {
            event.stopPropagation();
            if (!el.contains(event.relatedTarget)) clearDropHints();
        });
        el.addEventListener('drop', event => {
            event.preventDefault(); event.stopPropagation();
            const id = event.dataTransfer.getData('text/plain') || draggedTagId;
            clearDropHints(); draggedTagId = '';
            if (id && tag(id)) applyDroppedTag(el.dataset.dropVideo || el.dataset.dropTrack, id, el.hasAttribute('data-drop-video') ? 'video' : 'track');
        });
    }); document.querySelectorAll('[data-delete-track]').forEach(el => el.onclick = () => deleteTrack(el.dataset.deleteTrack)); document.querySelectorAll('[data-remove-song-tag]').forEach(el => el.onclick = event => { event.stopPropagation(); removeSongTag(el.dataset.trackId, el.dataset.removeSongTag); }); document.querySelectorAll('[data-delete-video]').forEach(el => el.onclick = event => { event.stopPropagation(); deleteVideo(el.dataset.deleteVideo); }); document.querySelectorAll('[data-remove-video-tag]').forEach(el => el.onclick = event => { event.stopPropagation(); removeVideoTag(el.dataset.videoId, el.dataset.removeVideoTag); }); }

function bindEditor() { document.querySelectorAll('[data-edit]').forEach(x => x.onclick = () => { editTrackId = x.dataset.edit; render(); }); document.querySelectorAll('[data-edit-close]').forEach(x => x.onclick = () => { editTrackId = ''; render(); }); document.querySelectorAll('[data-edit-add]').forEach(x => x.onclick = () => { const id = document.getElementById(`editAdd-${x.dataset.editAdd}`).value; if (id) {
    applyTag(x.dataset.editAdd, id);
    persistLibrary();
    render();
} }); document.querySelectorAll('[data-edit-new]').forEach(x => x.onclick = () => { const trackId = x.dataset.editNew, name = document.getElementById(`editNew-${trackId}`).value.trim(), scope = document.getElementById(`editScope-${trackId}`).value; if (!name)
    return; let found = tags.find(t => norm(t.name) === norm(name) && t.scope === scope); if (!found) {
    found = { id: `custom-${Date.now()}`, name, scope };
    tags.push(found);
} applyTag(trackId, found.id); persistLibrary(); rebuildIndexes(); render(); }); document.querySelectorAll('[data-edit-replace]').forEach(x => x.onclick = () => { const trackId = x.dataset.editReplace, oldId = document.getElementById(`editOld-${trackId}`).value, newId = document.getElementById(`editReplace-${trackId}`).value; if (!oldId || !newId || oldId === newId)
    return; const track = tracks.find(t => t.id === trackId), vs = versionsByTrack.get(trackId) || [], items = [track, ...vs, ...vs.flatMap(v => videosByVersion.get(v.id) || [])]; items.forEach(item => { if (!item)
    return; item.tagIds = item.tagIds.map(id => id === oldId ? newId : id).filter((id, index, all) => all.indexOf(id) === index); }); persistLibrary(); rebuildIndexes(); render(); }); document.querySelectorAll('[data-edit-delete]').forEach(x => x.onclick = () => { const trackId = x.dataset.editDelete, track = tracks.find(t => t.id === trackId); if (!track || !confirm(`确定删除「${track.title}」及其全部视频吗？`))
    return; const versionIds = new Set(versions.filter(v => v.trackId === trackId).map(v => v.id)); for (let i = videos.length - 1; i >= 0; i--)
    if (versionIds.has(videos[i].songVersionId))
        videos.splice(i, 1); for (let i = versions.length - 1; i >= 0; i--)
    if (versions[i].trackId === trackId)
        versions.splice(i, 1); const index = tracks.findIndex(t => t.id === trackId); if (index >= 0)
    tracks.splice(index, 1); favorites = favorites.filter(id => id !== trackId); localStorage.setItem('nicokara-favorites', JSON.stringify(favorites)); editTrackId = ''; persistLibrary(); rebuildIndexes(); render(); }); }

function restoreSearchFocus(input, selection) {
    input?.focus({preventScroll:true});
    if(input && selection)input.setSelectionRange(selection.start,selection.end,selection.direction);
}
function bindImeSearch(input, commit) {
    if (!input) return;
    let composing = false, lastValue = input.value, timer;
    const flush = () => {
        clearTimeout(timer);
        if (composing || !input.isConnected || input.value === lastValue) return;
        lastValue = input.value;
        if (input.id === 'search') songPage = 1;
        const selection = {start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection};
        commit(lastValue, selection);
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(flush, 200); };
    input.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
    input.addEventListener('compositionend', () => { composing = false; schedule(); });
    input.addEventListener('input', event => { if (!composing && !event.isComposing) schedule(); });
    input.addEventListener('change', schedule);
    input.addEventListener('keydown', event => { if (!composing && !event.isComposing && event.key === 'Enter') flush(); });
}


function exitBatchSelection() { batchMode=false; batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); }
function bindFilterPanel() {
    document.querySelector('[data-filter-toggle]')?.addEventListener('click', () => {
        filterPanelCollapsed = !filterPanelCollapsed;
        localStorage.setItem('nicokara-filter-collapsed', String(filterPanelCollapsed)); render();
        document.querySelector('[data-filter-toggle]')?.focus({preventScroll:true});
    });

}
function bindCardClickSelection() {
    if (batchMode) return;

}
function bind() {
 document.querySelectorAll('[data-tag-group-page]').forEach(button=>button.onclick=()=>{const name=button.dataset.tagGroupPage,position=window.scrollY;tagGroupPages.set(name,Number(button.dataset.targetPage));render();revealTagGroup(name,'.filter-panel',position);});

    bindFilterPanel();
    bindCardClickSelection();
    document.querySelector('.topbar')?.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (batchMode && button && !button.disabled && !button.hasAttribute('data-ktv-room')) { exitBatchSelection(); }
    }, {capture:true}); document.querySelectorAll('[data-page]').forEach(x => x.onclick = () => requestEditExit(() => { if (x.dataset.page === 'favorites' && cloud.configured && !currentUser) {
    showUserLogin();
    return;
} page = x.dataset.page; render(); })); document.querySelector('[data-admin-page]')?.addEventListener('click', () => requestEditExit(() => { if(!requireUserLogin())return;page = 'resource-search'; })); document.querySelector('[data-edit-mode]')?.addEventListener('click', () => { if (editMode) requestEditExit(); else
    toggleEditMode(); }); document.querySelector('[data-account]')?.addEventListener('click', () => requestEditExit(showAccount)); document.querySelectorAll('[data-tag]').forEach(x => x.onclick = () => { const id = x.dataset.tag; selected = selected.includes(id) ? selected.filter(y => y !== id) : [...selected, id]; render(); }); document.querySelectorAll('[data-expand]').forEach(x => x.onclick = e => { const fav = e.target.closest('[data-fav]'); if (fav) {
    e.stopPropagation(); void toggleFav(fav.dataset.fav, fav);
    return;
} const id = x.dataset.expand; expanded = expanded.includes(id) ? expanded.filter(y => y !== id) : [...expanded, id]; render(); }); document.querySelectorAll('[data-fav]').forEach(x => { if (!x.closest('[data-expand]'))
    x.onclick = event => { event.stopPropagation(); void toggleFav(x.dataset.fav, x); }; }); document.querySelectorAll('[data-singer-more]').forEach(x => x.onclick = () => { singerExpanded = x.dataset.singerMore === 'true'; singerPage = 1; render(); }); document.querySelectorAll('[data-singer-page]').forEach(x => x.onclick = () => { if (x.disabled)
    return; singerPage = Number(x.dataset.singerPage); render(); }); bindImeSearch(document.getElementById('search'), (value, selection) => { query = value; render(); restoreSearchFocus(document.getElementById('search'), selection); }); bindImeSearch(document.getElementById('tagQuery'), (value, selection) => { tagQuery = value; tagGroupPages.clear(); singerPage = 1; render(); restoreSearchFocus(document.getElementById('tagQuery'), selection); }); const clear = document.getElementById('clear'); if (clear)
    clear.onclick = () => { selected = []; render(); }; const random = document.getElementById('random'); if (random)
    random.onclick = () => { const all = filter().flatMap(r => r.versions.map(v => ({ r, v }))); const pick = all[Math.floor(Math.random() * all.length)]; if (pick) {
        query = pick.r.track.title;
        expanded = [pick.v.version.id];
        render();
    } }; bindCopyButtons(); bindEditor(); bindSongEntry(); bindCollectionImport(); bindSourceImport(); bindScheduledTasks(); }

function moveSidebarTag(id,scope,group,beforeId){
 if(!editMode||!Object.hasOwn(sidebarTagGroups,scope)||!group.trim())return;
 const item=tag(id);if(!item||id===beforeId)return;
 const peers=tags.filter(t=>t.id!==id&&tagPlacement(t).scope===scope&&tagPlacement(t).group===group).sort(compareSidebarTags);
 const index=peers.findIndex(t=>t.id===beforeId);peers.splice(index<0?peers.length:index,0,item);
 item.sidebarScope=scope;item.sidebarGroup=group;item.category=group;item.userEdited=true;
 peers.forEach((t,i)=>{t.sidebarOrder=i;});
 render();
}
function showTagEditor(id){
 if(!editMode)return;const item=tag(id);if(!item)return;const place=tagPlacement(item);
 const position={x:window.scrollX,y:window.scrollY,panelTop:document.querySelector('.filter-panel')?.scrollTop||0,panelLeft:document.querySelector('.filter-panel')?.scrollLeft||0};
 const overlay=modal(`<button class="auth-close" data-auth-close aria-label="关闭">×</button><h2>编辑标签</h2><form><label>标签文字<input name="tagName" value="${esc(item.name)}" required maxlength="120"></label><div class="tag-group-field"><label for="tagGroupSelect">分组</label><select id="tagGroupSelect" name="sidebarGroup" aria-controls="tagNewGroup"></select><label id="tagNewGroup" class="tag-new-group" hidden>新分组名称<input name="newGroup" maxlength="120" placeholder="输入新分组名称"></label></div><label>搜索别名（每行一个）<textarea name="aliases" rows="3">${esc((item.aliases||[]).join('\n'))}</textarea></label><span class="auth-error" role="status"></span><button type="submit">应用修改</button></form>`);
 const form=overlay.querySelector('form');
 const groups=[...new Set([place.group,...availableSidebarGroups(place.scope),...tags.filter(t=>tagPlacement(t).scope===place.scope).map(t=>tagPlacement(t).group)])];
 const groupSelect=form.elements.sidebarGroup;
 groupSelect.innerHTML=groups.map((group,index)=>`<option value="${index}" ${group===place.group?'selected':''}>${esc(group)}</option>`).join('')+'<option value="new">＋ 新建分组</option>';
 groupSelect.onchange=()=>{const creating=groupSelect.value==='new';overlay.querySelector('#tagNewGroup').hidden=!creating;form.elements.newGroup.required=creating;if(creating)form.elements.newGroup.focus();};

 form.onsubmit=event=>{event.preventDefault();if(!editMode){overlay.remove();return;}
  const name=form.elements.tagName.value.trim(),group=groupSelect.value==='new'?form.elements.newGroup.value.trim():groups[Number(groupSelect.value)];if(!name||!group){form.querySelector('.auth-error').textContent='请填写标签文字和分组';return;}
  const aliases=[...new Set(form.elements.aliases.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];
  const existing=tags.find(t=>t.id!==id&&!t.mergedInto&&t.id!=='settings-sidebar-groups'&&norm(t.name)===norm(name));
  if(existing){mergeLibraryTag(id,existing.id,aliases);overlay.remove();render();const panel=document.querySelector('.filter-panel');if(panel){panel.scrollTop=position.panelTop;panel.scrollLeft=position.panelLeft;}window.scrollTo({left:position.x,top:position.y,behavior:'instant'});showEditNotice('标签已合并，关联已迁移，保存后生效');return;}
  const changedPlace=place.group!==group;
  item.name=name;item.category=group;item.aliases=[...new Set(form.elements.aliases.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];item.userEdited=true;
  overlay.remove();if(changedPlace)moveSidebarTag(id,place.scope,group);else{item.sidebarScope=place.scope;item.sidebarGroup=group;render();}
  const panel=document.querySelector('.filter-panel');if(panel){panel.scrollTop=position.panelTop;panel.scrollLeft=position.panelLeft;}window.scrollTo({left:position.x,top:position.y,behavior:'instant'});
 };
}
function bindSidebarTagEditing(){
 if(!editMode)return;
 document.querySelectorAll('[data-delete-tag-group]').forEach(button=>button.onclick=()=>showDeleteTagGroup(button.dataset.deleteGroupScope,button.dataset.deleteTagGroup));
 document.querySelectorAll('[data-edit-tag]').forEach(button=>button.onclick=event=>{event.stopPropagation();showTagEditor(button.dataset.editTag);});
 document.querySelectorAll('.filter-panel [data-sidebar-group]').forEach(section=>{
  section.addEventListener('dragover',event=>{if(!draggedTagId)return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='move';section.classList.add('tag-group-drop');});
  section.addEventListener('dragleave',event=>{if(!section.contains(event.relatedTarget))section.classList.remove('tag-group-drop');});
  section.addEventListener('drop',event=>{event.preventDefault();event.stopPropagation();section.classList.remove('tag-group-drop');const id=event.dataTransfer.getData('text/plain')||draggedTagId;const target=event.target.closest('[data-tag]');moveSidebarTag(id,section.dataset.sidebarScope,section.dataset.sidebarGroup,target?.dataset.tag);draggedTagId='';});
 });
}

function showDeleteTagGroup(scope,group){
 if(!editMode)return;
 const members=tags.filter(t=>t.id!=='settings-sidebar-groups'&&tagPlacement(t).scope===scope&&tagPlacement(t).group===group);
 const destinations=[...new Set([...availableSidebarGroups(scope),...tags.filter(t=>t.id!=='settings-sidebar-groups'&&tagPlacement(t).scope===scope).map(t=>tagPlacement(t).group),'其他标签'])].filter(name=>name!==group&&!deletedSidebarGroups(scope).includes(name));
 const overlay=modal(`<button class="auth-close" data-auth-close aria-label="关闭">×</button><h2>删除分组</h2><p>删除“${esc(group)}”，保留其中的 ${members.length} 个标签及其关联。保存后生效。</p><form>${members.length?`<label>标签移至<select name="destination">${destinations.map((name,i)=>`<option value="${i}">${esc(name)}</option>`).join('')}</select></label>`:''}<button type="submit">删除分组</button></form>`);
 overlay.querySelector('form').onsubmit=event=>{event.preventDefault();if(!editMode){overlay.remove();return;}
  const destination=members.length?destinations[Number(event.currentTarget.elements.destination.value)]:null;
  for(const item of members){item.sidebarGroup=destination;item.category=destination;item.sidebarScope=scope;item.userEdited=true;}
  let settings=tags.find(t=>t.id==='settings-sidebar-groups');if(!settings){settings={id:'settings-sidebar-groups',name:'标签分组设置',scope:'custom',userEdited:true,deletedGroups:{}};tags.push(settings);}
  settings.deletedGroups??={};settings.deletedGroups[scope]=[...new Set([...(settings.deletedGroups[scope]||[]),group])];overlay.remove();render();
 };
}

function mergeLibraryTag(sourceId,targetId,aliases=[]){
 if(!editMode||sourceId===targetId)return false;const source=tag(sourceId),target=tag(targetId);if(!source||!target||target.mergedInto)return false;
 target.aliases=[...new Set([...(target.aliases||[]),...(source.aliases||[]),...aliases,source.name].filter(value=>value&&norm(value)!==norm(target.name)))];target.userEdited=true;
 for(const item of [...tracks,...versions,...videos])item.tagIds=[...new Set((item.tagIds||[]).map(id=>id===sourceId?targetId:id))];
 for(const item of tags)if(item.mergedInto===sourceId)item.mergedInto=targetId;
 const canonical=sourceId.startsWith('uploader-')||['on','off','vocal-unmarked','unrecorded','pending-review','new-recorded-song','pending-resource-search'].includes(sourceId);
 if(canonical){source.mergedInto=targetId;source.userEdited=true;}else tags.splice(tags.findIndex(t=>t.id===sourceId),1);
 selected=[...new Set(selected.map(id=>id===sourceId?targetId:id))];newCustomTagIds=newCustomTagIds.filter(id=>id!==sourceId);
 classifyLibraryTags();return true;
}


function applySongNameChanges(trackId,title,performerNames,versionNames=[],syncRelated=false){
 if(!editMode)return false;const track=tracks.find(t=>t.id===trackId);if(!track||!title.trim())return false;
 const changes=performerNames.map(({id,name})=>({item:tag(id),name:name.trim()}));
 if(changes.some(c=>!c.item||!c.name))return false;
 const names=new Map(changes.map(c=>[c.item.name,c.name]));
 track.title=title.trim();
 for(const version of versions){
  if((!syncRelated&&version.trackId!==trackId)||!(version.tagIds||[]).some(id=>changes.some(c=>c.item.id===id)))continue;
  if(names.has(version.displayName))version.displayName=names.get(version.displayName);
  else version.displayName=(version.displayName||'').split(/(、| × | · )/).map(part=>names.get(part)||part).join('');
 }
 const replacementIds=new Map();
 for(const {item,name} of changes){
  if(item.name===name)continue;
  if(syncRelated){item.name=name;item.userEdited=true;continue;}
  let replacement=tags.find(t=>!t.mergedInto&&t.id.startsWith('performer-')&&t.id!=='performer-unadded'&&t.scope===item.scope&&t.name===name);
  if(!replacement){replacement={...item,id:'performer-local-'+crypto.randomUUID(),name,aliases:[],userEdited:true};tags.push(replacement);}
  replacementIds.set(item.id,replacement.id);
 }
 for(const version of versions.filter(v=>v.trackId===trackId))version.tagIds=[...new Set((version.tagIds||[]).map(id=>replacementIds.get(id)||id))];
 for(const {id,name} of versionNames){
  const version=versions.find(v=>v.id===id&&v.trackId===trackId);if(!version)continue;
  const names=parseNewPerformers(name);
  version.displayName=names.join('、');
  version.tagIds=[...new Set([...(version.tagIds||[]).filter(id=>!id.startsWith('performer-')&&!['performer','歌手/乐队'].includes(tag(id)?.category)),...newPerformerTags(names).map(t=>t.id)])];
 }
 return true;
}
function bindSongNameEditing(){
 if(!editMode)return;
 document.querySelectorAll('[data-edit-song-name]').forEach(button=>button.onclick=()=>showSongNameEditor(button.dataset.editSongName));
}
function validSongReleaseInput(date,sourceUrl){
 return (!date||window.NicokaraSongRelease.validDate(date))&&(!sourceUrl||!!date&&window.NicokaraSongRelease.validUrl(sourceUrl));
}

function showSongNameEditor(id){
 if(!editMode)return;const track=tracks.find(t=>t.id===id);if(!track)return;
 const songVersions=versions.filter(v=>v.trackId===id);
 const performerIds=[...new Set(songVersions.flatMap(v=>v.tagIds||[]))].filter(id=>id.startsWith('performer-')&&id!=='performer-unadded'&&tag(id));
 const freeVersions=songVersions.filter(v=>!(v.tagIds||[]).some(id=>performerIds.includes(id)));
 const initialDate=track.releaseDate?.date||'',initialSource=track.releaseDate?.sourceUrl||'';
 const overlay=modal('<button class="auth-close" data-auth-close aria-label="关闭">×</button><h2>修改歌曲信息</h2><form><label>歌曲名称<input name="songTitle" value="'+esc(track.title)+'" required maxlength="300"></label>'+performerIds.map((id,i)=>'<label>歌手／乐队名称<input name="performer'+i+'" value="'+esc(tag(id).name)+'" required maxlength="120"></label>').join('')+freeVersions.map((v,i)=>'<label>歌手／乐队显示名称'+(freeVersions.length>1?'（版本 '+(i+1)+'）':'')+'<input name="version'+i+'" value="'+esc(v.displayName||'')+'" maxlength="300"></label>').join('')+'<label>歌曲发布时间<input type="date" name="releaseDate" min="1900-01-01" value="'+esc(initialDate)+'"></label><label>日期来源链接（选填）<input type="url" name="releaseSource" value="'+esc(initialSource)+'" maxlength="2000"></label><p>留空表示未知；修改日期后按人工记录保留。</p>'+(performerIds.length?'<label class="sync-related-option"><input type="checkbox" name="syncRelated">同步修改使用同一歌手／乐队标签的关联歌曲</label><p>不勾选时，只修改当前歌曲。</p>':'')+'<span class="auth-error" role="status"></span><button type="submit">应用修改</button></form>');
 const form=overlay.querySelector('form');
 form.elements.releaseDate.oninput=()=>{if(!form.elements.releaseDate.value)form.elements.releaseSource.value='';};
 form.onsubmit=event=>{event.preventDefault();
 const performers=performerIds.map((id,i)=>({id,name:form.elements['performer'+i].value}));
 const displays=freeVersions.map((v,i)=>({id:v.id,name:form.elements['version'+i].value}));
 const date=form.elements.releaseDate.value,sourceUrl=form.elements.releaseSource.value.trim();
 if(!validSongReleaseInput(date,sourceUrl)){form.querySelector('.auth-error').textContent='请填写有效日期和 HTTP 或 HTTPS 来源链接';return;}
 if(!applySongNameChanges(id,form.elements.songTitle.value,performers,displays,!!form.elements.syncRelated?.checked)){form.querySelector('.auth-error').textContent='请填写有效的歌曲和歌手名称';return;}
 if(date!==initialDate||sourceUrl!==initialSource)track.releaseDate=date?{date,source:'manual',sourceUrl,basis:'song-release'}:null;
 overlay.remove();render();showEditNotice('歌曲信息已修改，点击保存后生效');};
}
