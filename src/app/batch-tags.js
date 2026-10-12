function batchTagTargets() {
    const relatedVersions=versions.filter(v=>batchSelectedTrackIds.has(v.trackId));
    const versionIds=new Set(relatedVersions.map(v=>v.id));
    return [...tracks.filter(t=>batchSelectedTrackIds.has(t.id)),...relatedVersions,...videos.filter(v=>batchSelectedVideoIds.has(v.id)||versionIds.has(v.songVersionId))];
}
function removableBatchTag(id) { return !id.startsWith('performer-')&&!id.startsWith('uploader-')&&id!=='unrecorded'; }
function removeBatchTags(ids) {
    if(!editMode)return 0;
    const remove=new Set(ids.filter(removableBatchTag));let changed=0;
    for(const item of batchTagTargets()){
        const next=(item.tagIds||[]).filter(id=>!remove.has(id));
        if(next.length!==(item.tagIds||[]).length){item.tagIds=next;changed++;}
    }
    if(changed){persistLibrary();rebuildIndexes();render();}
    showEditNotice(changed?`已从 ${changed} 个条目移除标签，保存后生效`:'没有需要移除的标签');
    return changed;
}
function showBatchTagRemoval() {
    if(!editMode)return;
    const ids=[...new Set(batchTagTargets().flatMap(item=>item.tagIds||[]))].filter(id=>removableBatchTag(id)&&tag(id)).sort((a,b)=>tag(a).name.localeCompare(tag(b).name));
    if(!ids.length){showEditNotice('所选条目没有可删除的标签');return;}
    const dialog=document.createElement('dialog');dialog.className='edit-exit-dialog';
    dialog.innerHTML='<h2>批量删除标签</h2><p>从所选歌曲及其资源，或单独选中的资源中移除标签。保存后生效，取消编辑可撤回。</p><div class="batch-tag-options">'+ids.map(id=>'<label><input type="checkbox" value="'+esc(id)+'">'+esc(tag(id).name)+'</label>').join('')+'</div><div class="edit-exit-actions"><button type="button" class="dialog-close" data-tag-cancel aria-label="关闭">×</button><button type="button" data-tag-remove disabled>移除所选标签</button></div>';
    document.body.append(dialog);
    const submit=dialog.querySelector('[data-tag-remove]');
    dialog.onchange=()=>{submit.disabled=!dialog.querySelector('input:checked');};
    dialog.querySelector('[data-tag-cancel]').onclick=()=>dialog.close();
    submit.onclick=()=>{const chosen=[...dialog.querySelectorAll('input:checked')].map(input=>input.value);dialog.close();removeBatchTags(chosen);};
    dialog.addEventListener('cancel',event=>event.preventDefault());dialog.addEventListener('close',()=>dialog.remove());dialog.showModal();
}
function droppedTagTargets(targetId,id,targetKind) {
    if(!editMode||id.startsWith('performer-')||id.startsWith('uploader-'))return [];
    const label=tag(id);if(!label)return [];
    let targets=[];
    if(label.scope==='video'||(label.scope==='custom'&&targetKind==='video')){
        const selectedIds=batchMode&&batchSelectedVideoIds.size?batchSelectedVideoIds:null;
        if(selectedIds)targets=videos.filter(v=>selectedIds.has(v.id));
        else if(targetKind==='video')targets=videos.filter(v=>v.id===targetId);
        else {
            const ids=batchMode&&batchSelectedTrackIds.size?batchSelectedTrackIds:new Set([targetId]);
            const versionIds=new Set(versions.filter(v=>ids.has(v.trackId)).map(v=>v.id));
            targets=videos.filter(v=>versionIds.has(v.songVersionId));
        }
    } else if(targetKind==='track'){
        const ids=batchMode&&batchSelectedTrackIds.size?batchSelectedTrackIds:new Set([targetId]);
        targets=label.scope==='songVersion'?versions.filter(v=>ids.has(v.trackId)):tracks.filter(t=>ids.has(t.id));
    }
    return targets.filter(item=>!(id==='pending-review'&&!item.reviewEligible)&&JSON.stringify(window.NicokaraVocalTags.addExclusiveVideoTag(item.tagIds,id))!==JSON.stringify(item.tagIds));
}
function applyDroppedTag(targetId,id,targetKind) {
    const targets=droppedTagTargets(targetId,id,targetKind);
    let changed=0;
    for(const item of targets){
        if(id==='pending-review'&&!item.reviewEligible)continue;
        const next=window.NicokaraVocalTags.addExclusiveVideoTag(item.tagIds,id);
        if(JSON.stringify(next)!==JSON.stringify(item.tagIds)){item.tagIds=next;changed++;}
    }
    if(changed){
        const panel=document.querySelector('.filter-panel');
        const position={x:window.scrollX,y:window.scrollY,panelTop:panel?.scrollTop||0,panelLeft:panel?.scrollLeft||0};
        persistLibrary();rebuildIndexes();render();
        const nextPanel=document.querySelector('.filter-panel');
        if(nextPanel){nextPanel.scrollTop=position.panelTop;nextPanel.scrollLeft=position.panelLeft;}
        window.scrollTo({left:position.x,top:position.y,behavior:'instant'});
    }
    showEditNotice(changed?`已为 ${changed} 个条目添加标签`:'没有可添加此标签的条目');
    return changed;
}
