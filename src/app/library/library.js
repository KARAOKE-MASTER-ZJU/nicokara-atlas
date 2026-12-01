// Browser application: library. See src/app/README.md.
function ensureVocalTagDefinitions() {
    for (const [id,name] of [['on','On Vocal'],['off','Off Vocal'],['vocal-unmarked','未标注Vocal'],['vocal-pending-confirmation','Vocal待确认']]) {
        if (!tags.some(tag => tag.id === id)) tags.push({id,name,scope:'video',category:'人声'});
    }
}
function ensureUploaderTagDefinitions() {
    for(const video of videos)if(/^[1-9][0-9]*$/.test(String(video.uploaderId??''))){
        const id='uploader-'+video.uploaderId;
        if(!tags.some(t=>t.id===id))tags.push({id,name:video.uploader||'UID '+video.uploaderId,scope:'video',category:'UP主',uploaderId:String(video.uploaderId)});
        if(!video.tagIds.includes(id))video.tagIds.push(id);
    }
}
function libraryPayload() { ensureVocalTagDefinitions(); ensureUploaderTagDefinitions(); resolveMergedTagReferences(); return { tags, tracks, versions, videos }; }



function applyLibraryData(data) { tags.splice(0, tags.length, ...data.tags); tracks.splice(0, tracks.length, ...data.tracks); versions.splice(0, versions.length, ...data.versions); videos.splice(0, videos.length, ...data.videos); if (!preserveExistingResources) {
    normalizeTagMetadata();
    normalizeVideoMetadata();
} if (!preserveExistingResources && window.NicokaraVocalTags) {
    fillMissingVocalTags();
    screenDurationTags();
} rebuildIndexes(); }

function scheduleCloudLibrarySave() {
    librarySync?.markDirty();
  }

function persistLibrary() { if(!requireUserLogin())return; if (editMode)
    return; if (!preserveExistingResources)
    normalizeVideoMetadata(); screenDurationTags(); cleanupUnusedTags(); const data = libraryPayload(); rebuildIndexes(); if (!libraryStorage) throw new Error('本机曲库存储尚未就绪'); libraryStorage.setItem('nicokara-library', JSON.stringify(data)); libraryStorage.setItem(libraryDirtyKey, '1'); scheduleCloudLibrarySave(); }

async function publishLibrary() {
    if (!adminSession) { showAdminLogin(); return; }
    if (editMode || !confirm('将当前曲库发布给所有访问者？')) return;
    persistLibrary();
    const saved = await librarySync.retry();
    showEditNotice(saved ? '共享曲库发布成功' : '本机数据已保留，请查看同步状态');
  }

function openHistoryDb() { return window.NicokaraHistory.open(); }
async function saveVersionBackup(reason = '编辑保存', source = null) {
    const data=source||{tags,tracks,versions,videos,favorites};
    await window.NicokaraHistory.save({createdAt:new Date().toISOString(),reason,favoritesOwner:currentUser||null,summary:{tracks:data.tracks.length,videos:data.videos.length,tags:data.tags.length},data:JSON.parse(JSON.stringify(data))});
}
async function listVersionBackups() { return window.NicokaraHistory.list(); }
async function hasVersionBackup() { return window.NicokaraHistory.has(); }

async function restoreVersionBackup(id) { const db = await openHistoryDb(), snapshot = await new Promise((resolve, reject) => { const request = db.transaction('versions', 'readonly').objectStore('versions').get(Number(id)); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); db.close(); if (!snapshot)
    return; await saveVersionBackup('恢复前自动备份'); const data = snapshot.data; tags.splice(0, tags.length, ...data.tags); tracks.splice(0, tracks.length, ...data.tracks); versions.splice(0, versions.length, ...data.versions); videos.splice(0, videos.length, ...data.videos); if(snapshot.favoritesOwner===currentUser)favorites = data.favorites || []; editMode = false; editSnapshot = null; rebuildIndexes(); persistLibrary(); localStorage.setItem('nicokara-favorites', JSON.stringify(favorites)); document.querySelector('.history-overlay')?.remove(); render(); }

async function showVersionHistory() {
    if (!requireUserLogin()) return;
    const overlay = modal('本机版本历史', '<p role="status">正在读取备份…</p>', {
        actions: '<button type="button" data-auth-close data-history-close>关闭</button>'
    });
    overlay.classList.add('history-overlay', 'dialog-wide');
    const body = overlay.querySelector('.dialog-body');
    try {
        const items = await listVersionBackups();
        if (!overlay.isConnected) return;
        if (!items.length) { body.innerHTML = '<p class="dialog-hint">尚无已保存的编辑版本</p>'; return; }
        body.innerHTML = `<div class="history-list">${items.map(item => `<div class="history-item"><div><strong>${new Date(item.createdAt).toLocaleString('zh-CN')}</strong><span>${esc(item.reason)} · ${item.summary.tracks} 首歌曲 · ${item.summary.videos} 个资源</span></div><button type="button" data-history-restore="${esc(item.id)}">恢复</button></div>`).join('')}</div><p class="auth-error" role="status"></p>`;
        body.querySelectorAll('[data-history-restore]').forEach(button => button.onclick = async () => {
            if (!confirm('恢复此版本？当前状态会先自动备份。')) return;
            try { await restoreVersionBackup(button.dataset.historyRestore); }
            catch { body.querySelector('.auth-error').textContent = '无法恢复版本'; }
        });
    } catch {
        if (overlay.isConnected) body.querySelector('[role="status"]').textContent = '无法读取版本历史';
    }
}

let editUndoHistory = [], editUndoCurrent = null;
function editUndoSnapshot() { return JSON.stringify({tags, tracks, versions, videos, favorites, newCustomTagIds}); }
function recordEditUndo() {
    if (!editMode) { editUndoHistory = []; editUndoCurrent = null; return; }
    const next = editUndoSnapshot();
    if (editUndoCurrent !== null && next !== editUndoCurrent) {
        editUndoHistory.push(editUndoCurrent);
        if (editUndoHistory.length > 30) editUndoHistory.shift();
    }
    editUndoCurrent = next;
}
function undoEditOperation() {
    if (!editMode || researching || !editUndoHistory.length) return;
    const saved = JSON.parse(editUndoHistory.pop());
    for (const [items, restored] of [[tags,saved.tags],[tracks,saved.tracks],[versions,saved.versions],[videos,saved.videos]]) items.splice(0,items.length,...restored);
    favorites = saved.favorites; newCustomTagIds = saved.newCustomTagIds;
    editUndoCurrent = editUndoSnapshot();
    rebuildIndexes(); render(); showEditNotice('已撤回上一步操作');
}

function restoreEditSnapshot() { if (!editSnapshot)
    return; const saved = JSON.parse(editSnapshot); tags.splice(0, tags.length, ...saved.tags); tracks.splice(0, tracks.length, ...saved.tracks); versions.splice(0, versions.length, ...saved.versions); videos.splice(0, videos.length, ...saved.videos); favorites = saved.favorites; rebuildIndexes(); }

async function toggleEditMode() { if(!requireUserLogin())return;batchMode=false; batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); editTrackId = ''; if (editMode)
    return; newCustomTagIds = []; showEditNotes = false; editSnapshot = JSON.stringify({ tags, tracks, versions, videos, favorites }); try {
    if (!(await hasVersionBackup()))
        await saveVersionBackup('初始版本', JSON.parse(editSnapshot));
}
catch { } editMode = true; page = 'library'; render(); }

function cancelEditChanges() { batchMode=false; batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); if (!editMode)
    return; const changed = hasUnsavedEditChanges(); restoreEditSnapshot(); newCustomTagIds = []; showEditNotes = false; editMode = false; editSnapshot = null; editTrackId = ''; page = 'library'; render(); if (changed) showEditNotice('已放弃修改'); }

async function saveEditChanges() { batchMode=false; batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); if (!editMode)
    return; classifyLibraryTags(); newCustomTagIds = []; cleanupUnusedTags(true); try {
    await saveVersionBackup();
}
catch {
    alert('版本备份失败，但本次修改仍会保存');
} const snapshot = editSnapshot;
  editMode = false;
  try { persistLibrary(); await libraryStorage.flush(); localStorage.setItem('nicokara-favorites', JSON.stringify(favorites)); }
  catch { editMode = true; editSnapshot = snapshot; showEditNotice('保存失败，修改仍保留在编辑模式，请重试'); return false; }
  editSnapshot = null; editTrackId = ''; page = 'library'; render(); showEditNotice('修改已保存'); return true; }

function hasUnsavedEditChanges() {
    return editMode && editSnapshot !== null && editSnapshot !== JSON.stringify({ tags, tracks, versions, videos, favorites });
}

let editExitPending = null;
async function requestEditExit(afterExit = () => {}) {
    if (!editMode) { afterExit(); render(); return true; }
    if (researching) return false;
    if (!hasUnsavedEditChanges()) {
        editMode = false; editSnapshot = null; editTrackId = ''; newCustomTagIds = []; showEditNotes = false;
        afterExit(); render(); return true;
    }
    if (editExitPending) return false;
    let saving = false, leaving = false, resolveExit;
    editExitPending = new Promise(resolve => { resolveExit = resolve; });
    const dialog = modal('是否保存本次编辑？', '<p>有尚未保存的修改。保存后退出，或放弃本次修改。</p><p class="edit-exit-error" role="alert" hidden></p>', {
        initialFocus: '[data-edit-stay]',
        actions: '<button type="button" class="dialog-leading" data-edit-stay>继续编辑</button><button type="button" data-edit-discard>不保存</button><button type="button" class="save-edit-button" data-edit-save>保存并退出</button>',
        onClose() {
            editExitPending = null;
            if (leaving) { afterExit(); render(); }
            resolveExit(leaving);
        }
    });
    dialog.classList.add('edit-exit-dialog');
    const finish = () => { leaving = true; dialog.remove(); };
    dialog.querySelector('[data-edit-stay]').onclick = () => dialog.remove();
    dialog.addEventListener('cancel', event => { event.preventDefault(); });
    dialog.querySelector('[data-edit-discard]').onclick = () => { cancelEditChanges(); finish(); };
    dialog.querySelector('[data-edit-save]').onclick = async () => {
        if (saving) return; saving = true;
        const buttons = [...dialog.querySelectorAll('button')]; buttons.forEach(button => { button.disabled = true; });
        let saved;
        try { saved = await saveEditChanges(); } catch { saved = false; }
        if (saved) { finish(); return; }
        const error = dialog.querySelector('.edit-exit-error'); error.hidden = false; error.textContent = '保存失败，修改仍保留。请重试或继续编辑。';
        saving = false;
        buttons.forEach(button => { button.disabled = false; });
    };
    return editExitPending;
}

function guardEditUnload(event) {
    if (!hasUnsavedEditChanges() && !libraryStorage?.saving) return;
    event.preventDefault(); event.returnValue = '';
}

function applyTag(trackId, id) { if (id.startsWith('performer-') || id.startsWith('uploader-')) return; const target = tag(id), track = tracks.find(item => item.id === trackId), vs = versionsByTrack.get(trackId) || []; if (!target || !track)
    return; if (['track', 'custom'].includes(target.scope)) {
    if (!track.tagIds.includes(id))
        track.tagIds.push(id);
    return;
} if (target.scope === 'songVersion')
    vs.forEach(version => { if (!version.tagIds.includes(id))
        version.tagIds.push(id); }); }

function removeSongTag(trackId, id) { if (id.startsWith('performer-') || id.startsWith('uploader-')) return; const track = tracks.find(t => t.id === trackId), vs = versionsByTrack.get(trackId) || [], items = [track, ...vs, ...vs.flatMap(v => videosByVersion.get(v.id) || [])]; items.forEach(item => { if (item)
    item.tagIds = item.tagIds.filter(tagId => tagId !== id); }); persistLibrary(); rebuildIndexes(); render(); }

function deleteTrack(trackId) { const versionIds = new Set(versions.filter(v => v.trackId === trackId).map(v => v.id)); for (let i = videos.length - 1; i >= 0; i--)
    if (versionIds.has(videos[i].songVersionId))
        videos.splice(i, 1); for (let i = versions.length - 1; i >= 0; i--)
    if (versions[i].trackId === trackId)
        versions.splice(i, 1); const index = tracks.findIndex(t => t.id === trackId); if (index >= 0)
    tracks.splice(index, 1); favorites = favorites.filter(id => id !== trackId); if (!editMode)
    localStorage.setItem('nicokara-favorites', JSON.stringify(favorites)); persistLibrary(); rebuildIndexes(); render(); }

function classifyLibraryTags(){
 const songIds=new Set([...tracks,...versions].flatMap(item=>item.tagIds||[])),resourceIds=new Set(videos.flatMap(item=>item.tagIds||[]));
 for(const item of tags){
  if(item.id==='settings-sidebar-groups'||item.mergedInto)continue;
  const song=songIds.has(item.id),resource=resourceIds.has(item.id);
  const type=song&&!resource?'song':resource&&!song?'resource':'shared';
  item.sidebarScope=type;
  item.scope=type==='song'?(item.id.startsWith('performer-')?'songVersion':'track'):type==='resource'?'video':'custom';
 }
}

function resolveMergedTagReferences(){
 const redirects=new Map(tags.filter(t=>t.mergedInto).map(t=>[t.id,t.mergedInto]));
 for(const item of [...tracks,...versions,...videos])item.tagIds=[...new Set((item.tagIds||[]).map(id=>{const seen=new Set();while(redirects.has(id)&&!seen.has(id)){seen.add(id);id=redirects.get(id);}return id;}))];
}

