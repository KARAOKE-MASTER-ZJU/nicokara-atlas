function selectAllBatchResources(results) {
    for (const result of results) for (const version of result.versions) for (const video of version.videos) batchSelectedVideoIds.add(video.id);
}
function canSelectBatchTrack(result, editing = false) {
    return editing || result.versions.some(version => version.videos.some(video => !resourceUnavailable(video)));
}
function selectAllBatchResults(results, includeResources) {
    for (const result of results) {
        if (!canSelectBatchTrack(result, includeResources)) continue;
        batchSelectedTrackIds.add(result.track.id);
        if (includeResources) for (const version of result.versions) for (const video of version.videos) batchSelectedVideoIds.add(video.id);
    }
}
// Browser application: tools. See src/app/README.md.
function trackExportData(trackId) { const track = tracks.find(item => item.id === trackId), trackVersions = versionsByTrack.get(trackId) || [], performers = [...new Set(trackVersions.map(item => item.displayName).filter(Boolean))], resources = trackVersions.flatMap(version => (videosByVersion.get(version.id) || []).map(video => ({ id: video.id, title: video.title, url: video.url || '', duration: video.duration || '' }))); return track ? { id: track.id, title: track.title, performers: performers.join(' × '), resources } : null; }

function csvCell(value) { const text = String(value ?? ''); return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; }

function downloadExport(format, includeResources) { const selectedTracks = tracks.map(track => trackExportData(track.id)).filter(item => item && (batchSelectedTrackIds.has(item.id) || (includeResources && item.resources.some(resource => batchSelectedVideoIds.has(resource.id))))).map(item => ({...item, resources: item.resources.filter(resource => batchSelectedVideoIds.has(resource.id))})); if (!selectedTracks.length) {
    showEditNotice('请先选择歌曲');
    return;
} let content, mime, extension; if (format === 'csv') {
    const rows = [includeResources ? ['歌曲ID', '歌曲名称', '歌手', '资源名称', '资源链接', '视频时长'] : ['歌曲ID', '歌曲名称', '歌手']];
    for (const item of selectedTracks) {
        if (includeResources) {
            if (item.resources.length)
                item.resources.forEach(resource => rows.push([item.id, item.title, item.performers, resource.title, resource.url, resource.duration]));
            else
                rows.push([item.id, item.title, item.performers, '', '', '']);
        }
        else
            rows.push([item.id, item.title, item.performers]);
    }
    content = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
    mime = 'text/csv;charset=utf-8';
    extension = 'csv';
}
else {
    content = selectedTracks.map(item => { const heading = [item.id, item.title, item.performers].filter(Boolean).join(' | '); if (!includeResources)
        return heading; return [heading, ...(item.resources.length ? item.resources.map(resource => `  - ${resource.title}${resource.url ? ` | ${resource.url}` : ''}${resource.duration ? ` | 时长：${resource.duration}` : ''}`) : ['  - 暂无资源'])].join('\n'); }).join('\n\n');
    mime = 'text/plain;charset=utf-8';
    extension = 'txt';
} const blob = new Blob([content], { type: mime }), url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = `nicokara-atlas-${new Date().toISOString().slice(0, 10)}.${extension}`; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); showEditNotice(`已导出 ${selectedTracks.length} 首歌曲`); }

let resourceSearchJob = null;
let resourceSearchSubmitting = false;
const observedResourceJobIds=new Set();
let dismissedResourceJobId='';
try{dismissedResourceJobId=localStorage.getItem('atlas-dismissed-resource-job-v2')||'';}catch{}
function resourceJobLabel(job){
 const names={manual:'手动添加资源',video:'视频导入',uploader:'UP 主视频导入',season:'合集导入',series:'视频列表导入',favorite:'收藏夹导入'};
 return job.job_type==='import'?(names[job.source?.kind]||'资源导入'):'查找资源';
}
function displayResourceSearchProgress() {
    let panel=document.getElementById('resourceSearchProgress');
    const active=resourceSearchJob&&['queued','running','paused'].includes(resourceSearchJob.status);
    if(active)observedResourceJobIds.add(resourceSearchJob.id);
    const startButton=document.querySelector('[data-resource-start]');
    if(startButton){startButton.disabled=resourceSearchSubmitting||!(typeof taskSelectedTrackIds==='function'?taskSelectedTrackIds().length:resourceSearchSelection.size);startButton.textContent=resourceSearchSubmitting?'正在提交…':active?'加入队列':'查找资源';}
    if(!resourceSearchJob||resourceSearchJob.status==='cancelled'||(['completed','failed'].includes(resourceSearchJob.status)&&(resourceSearchJob.id===dismissedResourceJobId||dismissedTaskIds('resource').includes(resourceSearchJob.id)))||(resourceSearchJob.status==='completed'&&!resourceSearchJob.failures?.length&&!observedResourceJobIds.has(resourceSearchJob.id))){panel?.remove();return;}
    const host=['resource-search','admin'].includes(page)?document.querySelector('[data-resource-job-host]'):null;
    if(!host){panel?.remove();return;}
    if(!panel){panel=document.createElement('div');panel.id='resourceSearchProgress';}
    if(panel.parentElement!==host)host.append(panel);
    panel.className='resource-progress-card';
    const job=resourceSearchJob,done=['completed','cancelled','failed'].includes(job.status),failed=job.status==='failed';
    const missingSource=failed&&job.failures?.some(f=>f.code==='SOURCE_NOT_FOUND');
    const importing=job.job_type==='import',total=importing?job.total:job.track_ids.length;
    const totalText=total==null?'—':total,progressMax=total||Math.max(1,job.completed+1),label=resourceJobLabel(job);
    if(done)panel.className+=' resource-progress-completed';
    const retrying=false;
    const resourceCount=importing?(job.pending||0):Array.isArray(job.resource_track_ids)?job.resource_track_ids.length:null;
    const strategy=job.search_strategy;
    const cooldown=strategy?Math.max(0,Math.ceil((strategy.cooldownUntil-Date.now())/1000)):0;
    const strategyText=cooldown?' · 请求较多，约 '+vocalTime(cooldown)+'后继续':'';
    const autoPause=job.status==='paused'&&job.retry_not_before;
    const pauseMinutes=autoPause?Math.max(0,Math.ceil((new Date(job.retry_not_before).getTime()-Date.now())/60000)):0;
    const heading=missingSource?label+' · 来源已失效':failed?label+'失败':done?label+'已完成':job.status==='paused'?label+'已暂停':job.status==='queued'?'等待开始 · '+label:'正在执行 · '+label;
    const etaText=!importing&&!done?' · '+(job.status==='queued'?'预计执行约 ':'预计剩余约 ')+vocalTime(job.estimated_seconds)+(job.estimate_provisional?' · 预估':''):'';
    const counts=job.attribution_counts;
    const attributionText=counts?' · 重复 '+(counts.duplicate||0)+' · 未匹配 '+(counts.noName||0)+' · 待核对 '+(counts.ambiguous||0)+' · 读取失败 '+(counts.metadataFailure||0):'';
    const currentText = (failed?(job.failures?.[0]?.message||'任务失败，请检查来源。')+(missingSource?' 已停止自动重试，已导入资源保留。':''):job.status==='paused'?(autoPause?'暂时无法读取，约 '+pauseMinutes+' 分钟后自动重试。':'已暂停，可从当前进度继续。'):job.current_title?(importing?'当前视频：':'当前歌曲：')+job.current_title:done?(job.failures.length?'已结束。可重试失败歌曲，刷新页面查看新增资源。':'已完成。刷新页面查看新增资源。'):'已提交，等待开始。')+(retrying?' · 补充重试 '+(job.retry_completed||0)+' / '+job.retry_track_ids.length:'')+etaText+(importing?" · 已跳过 "+(job.skipped||0)+" 个":"")+attributionText;
    const structure = JSON.stringify([job.id,job.status,job.job_type,!!autoPause,resourceSearchSubmitting,done?job.failures:null,job.queued_jobs]);
    if (panel.progressStructure === structure) {
        const metrics = [job.completed+' / '+totalText,job.added,resourceCount===null?'—':resourceCount,job.failures.length];
        panel.querySelectorAll('.job-metrics b').forEach((node,index)=>{node.textContent=String(metrics[index]);});
        panel.querySelector('.job-current').textContent=currentText+strategyText;
        const progress=panel.querySelector('progress');
        if(progress){progress.max=progressMax;progress.value=job.completed;}
        return;
    }
    panel.progressStructure = structure;
    panel.innerHTML='<strong>'+heading+'</strong><div class="job-metrics"><span><b>'+job.completed+' / '+totalText+'</b><small>'+(importing?'已处理视频':'已处理')+'</small></span><span><b>'+job.added+'</b><small>新增资源</small></span><span><b>'+(resourceCount===null?'—':resourceCount)+'</b><small>'+(importing?'待核对':'有资源')+'</small></span><span><b>'+job.failures.length+'</b><small>'+(failed?'失败':'待重试')+'</small></span></div><span class="job-current" role="status">'+esc(currentText)+'</span>';
    if(done)panel.innerHTML+='<div class="resource-job-actions resource-completed-actions">'+(!importing&&job.failures.length?'<button type="button" data-retry-resource-job title="重新搜索本轮失败歌曲">重试</button>':'')+'<button type="button" data-close-resource-job class="task-close" aria-label="关闭已结束任务" title="关闭已结束任务">×</button></div>';
    if(strategyText)panel.querySelector('.job-current').append(document.createTextNode(strategyText));
    if(['resource-search','admin'].includes(page))panel.innerHTML+=`<progress max="${progressMax}" value="${job.completed}" aria-label="搜索资源进度"></progress>`;
    if(job.status==='queued')panel.querySelector('strong').textContent=label+'等待开始';
    if(!done){
        panel.innerHTML+='<div class="resource-job-actions"><button type="button" data-pause-resource-job>'+(job.status==='paused'?'继续':'暂停')+'</button><button type="button" data-cancel-resource-job>停止</button></div>';
        if(job.status==='paused')panel.querySelector('strong').textContent=label+'已暂停';
    }
    if(job.queued_jobs?.length)panel.innerHTML+=`<div class="resource-job-queue"><strong>排队任务（${job.queued_jobs.length}）</strong><p>按顺序执行，无需保持网页打开。</p>${job.queued_jobs.map((queued,index)=>`<div class="resource-job-queue-row"><span>第 ${index+1} 个 · ${esc(resourceJobLabel(queued))} · ${queued.job_type==='import'?esc(queued.source?.input||''):queued.track_ids.length+' 首歌曲'}</span><button type="button" data-pause-queued-job="${esc(queued.id)}">${queued.status==='paused'?'继续':'暂停'}</button><button type="button" data-cancel-queued-job="${esc(queued.id)}">取消排队</button></div>`).join('')}</div>`;
    panel.querySelectorAll('[data-pause-queued-job]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;try{const queued=job.queued_jobs.find(item=>item.id===button.dataset.pauseQueuedJob);const updated=await cloud.pauseResourceSearch(queued.id,queued.status!=='paused',adminSession?.access_token);if(resourceSearchJob?.queued_jobs)resourceSearchJob.queued_jobs=resourceSearchJob.queued_jobs.map(item=>item.id===updated.id?{...item,...updated}:item).filter(item=>item.status!=='cancelled');displayResourceSearchProgress();void pollResourceSearch();}catch(error){showEditNotice(error.message);button.disabled=false;}}));
    panel.querySelectorAll('[data-cancel-queued-job]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;try{const updated=await cloud.cancelResourceSearch(button.dataset.cancelQueuedJob,adminSession?.access_token);if(resourceSearchJob?.queued_jobs)resourceSearchJob.queued_jobs=resourceSearchJob.queued_jobs.map(item=>item.id===updated.id?{...item,...updated}:item).filter(item=>item.status!=='cancelled');displayResourceSearchProgress();void pollResourceSearch();}catch(error){showEditNotice(error.message);button.disabled=false;}}));
    const retryButton=panel.querySelector('[data-retry-resource-job]');
    if(retryButton)retryButton.disabled=resourceSearchSubmitting;
    retryButton?.addEventListener('click',()=>researchSelectedTracks([...new Set(job.failures.map(f=>f.trackId))]));
    panel.querySelector('[data-close-resource-job]')?.addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;try{await dismissFinishedTask('resource',job.id);dismissedResourceJobId=job.id;resourceSearchJob=null;panel.remove();}catch(error){showEditNotice(error.message);button.disabled=false;}});
    panel.querySelector('[data-cancel-resource-job]')?.addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;try{const updated=await cloud.cancelResourceSearch(job.id,adminSession?.access_token);if(resourceSearchJob?.id===updated.id)resourceSearchJob={...resourceSearchJob,...updated};displayResourceSearchProgress();void pollResourceSearch();}catch(error){showEditNotice(error.message);panel.progressStructure=null;displayResourceSearchProgress();}finally{button.disabled=false;}});
    panel.querySelector('[data-pause-resource-job]')?.addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;try{const updated=await cloud.pauseResourceSearch(job.id,job.status!=='paused',adminSession?.access_token);if(resourceSearchJob?.id===updated.id)resourceSearchJob={...resourceSearchJob,...updated};displayResourceSearchProgress();void pollResourceSearch();}catch(error){showEditNotice(error.message);displayResourceSearchProgress();}finally{button.disabled=false;}});

}
let resourceSearchPolling=false;
async function pollResourceSearch() {
    if(!cloud.getResourceSearch||resourceSearchPolling)return;
    resourceSearchPolling=true;
    // Poll progress only. Pull the shared library when the page opens or reloads.
    try{await syncDismissedTasks('resource');resourceSearchJob=await cloud.getResourceSearch();displayResourceSearchProgress();if(typeof refreshImportReviews==='function')void refreshImportReviews();}catch{/* Keep the last known progress during temporary network loss. */}
    finally{resourceSearchPolling=false;if(typeof taskPollers!=='undefined')taskPollers[0]?.reschedule();}
}
async function researchSelectedTracks(selectedIds) {
    if(resourceSearchSubmitting)return;
    const ids=selectedIds||[...batchSelectedTrackIds];if(!ids.length)return;
    if(hasUnsavedEditChanges()){showEditNotice('请先保存手动修改，再启动后台搜索；搜索结果会自动录入');return;}
    if(!cloud.startResourceSearch){showEditNotice('服务器尚未支持后台搜索');return;}
    resourceSearchSubmitting=true;displayResourceSearchProgress();
    try{
        const submitted=await cloud.startResourceSearch(ids,adminSession?.access_token);
        observedResourceJobIds.add(submitted.id);
        // Keep task selections so the same targets can be checked or labeled.
        if(!resourceSearchJob||!['queued','running','paused'].includes(resourceSearchJob.status))resourceSearchJob=submitted;
        editMode=false;editSnapshot=null;batchMode=false;batchSelectedTrackIds.clear();batchSelectedVideoIds.clear();
        displayResourceSearchProgress();void pollResourceSearch();
        showEditNotice(resourceSearchJob?.id!==submitted.id?'已加入队列，前面的任务结束后自动开始':'搜索任务已提交');
    }catch(error){showEditNotice(error.message);}
    finally{resourceSearchSubmitting=false;displayResourceSearchProgress();}
}

function deleteBatchSelection() {
    if (!editMode) return;
    const ids = new Set(tracks.filter(track => batchSelectedTrackIds.has(track.id)).map(track => track.id));
    const versionIds = new Set(versions.filter(version => ids.has(version.trackId)).map(version => version.id));
    const videoIds = new Set(videos.filter(video => versionIds.has(video.songVersionId) || batchSelectedVideoIds.has(video.id)).map(video => video.id));
    if (!ids.size && !videoIds.size) return;
    const summary = [ids.size ? `${ids.size} 首歌曲` : '',videoIds.size ? `${videoIds.size} 个资源` : ''].filter(Boolean).join('及');
    if (!confirm(`删除所选 ${summary}？删除歌曲会一并删除其全部资源。点击“保存”后同步，点击“取消”可恢复。`)) return;
    for (let i = videos.length - 1; i >= 0; i--) if (videoIds.has(videos[i].id)) videos.splice(i, 1);
    for (let i = versions.length - 1; i >= 0; i--) if (versionIds.has(versions[i].id)) versions.splice(i, 1);
    for (let i = tracks.length - 1; i >= 0; i--) if (ids.has(tracks[i].id)) tracks.splice(i, 1);
    favorites = favorites.filter(id => !ids.has(id) && !versionIds.has(id) && !videoIds.has(id));
    batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); rebuildIndexes(); render();
    showEditNotice(`已删除 ${summary}，保存后生效`);
}

function setupLibraryTools(results, pagedResults) {
    if (page === 'admin') return;
    const tools = document.querySelector('.library-view-tools');
    if (!tools) return;
    const pageIds = new Set(pagedResults.map(result => result.track.id));
    const resourceIds = result => [...new Set(result.versions.flatMap(version => version.videos.filter(video => editMode || !resourceUnavailable(video)).map(video => video.id)))];
    const pageResourceIds = new Set(pagedResults.flatMap(resourceIds));
    const selectableTrackIds = new Set(results.filter(result => canSelectBatchTrack(result, editMode)).map(result => result.track.id));
    for (const id of batchSelectedTrackIds) if (!selectableTrackIds.has(id)) batchSelectedTrackIds.delete(id);
    for (const id of batchSelectedVideoIds) if (!results.some(result => resourceIds(result).includes(id))) batchSelectedVideoIds.delete(id);
    const batchButton = document.createElement('button'); batchButton.type = 'button';
    batchButton.className = `batch-mode-button${batchMode ? ' active' : ''}`;
    batchButton.textContent = batchMode ? '退出批量' : '批量选择'; batchButton.disabled = researching;
    batchButton.onclick = () => { batchMode = !batchMode; batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); render(); };
    tools.prepend(batchButton);
    if(typeof setupFavoriteOrderTools==='function')setupFavoriteOrderTools(tools,batchButton);
    if (!batchMode) return;
    const bar = document.createElement('div'); bar.className = 'batch-export-bar';
    bar.innerHTML = `<div class="batch-export-summary"><strong data-batch-count></strong><button type="button" data-batch-select-all>选择所有歌曲</button>${editMode ? '<button type="button" data-batch-select-all-resources>选择所有资源</button>' : ''}<button type="button" data-batch-all>全选本页歌曲</button>${editMode ? '<button type="button" data-batch-resources>全选本页资源</button>' : ''}<button type="button" data-batch-clear>清空选择</button></div>${editMode ? '<button type="button" class="batch-export-button" data-batch-delete>删除</button><button type="button" class="batch-export-button" data-batch-delete-tags>删除标签</button>' : `<button type="button" data-batch-favorite>${page === 'favorites' ? cloud.getFavoriteCollections ? '管理收藏合集' : '取消收藏' : '添加收藏'}</button>`}<div class="batch-research-status" role="status" ${researchStatus && editMode ? '' : 'hidden'}>${esc(researchStatus)}</div>`;
    document.querySelector('.results-toolbar')?.after(bar);
    if (!editMode) {
        const order = document.createElement('button'); order.type = 'button';
        order.dataset.ktvBatch = ''; order.textContent = '批量点歌';
        order.onclick = () => void AtlasKtv.batchAdd(results);
        bar.querySelector('.batch-research-status').before(order);
    }
    const refresh = () => {
        bar.querySelector('[data-batch-count]').textContent = `已选 ${batchSelectedTrackIds.size} 首歌曲${` · ${batchSelectedVideoIds.size} 个资源`}`;
        bar.querySelector('[data-batch-delete]')?.toggleAttribute('disabled', researching || (!batchSelectedTrackIds.size && !batchSelectedVideoIds.size));
        bar.querySelector('[data-batch-delete-tags]')?.toggleAttribute('disabled', researching || (!batchSelectedTrackIds.size && !batchSelectedVideoIds.size));
        bar.querySelector('[data-batch-favorite]')?.toggleAttribute('disabled', batchFavoriteBusy || (!batchSelectedTrackIds.size && !batchSelectedVideoIds.size));
        bar.querySelector('[data-ktv-batch]')?.toggleAttribute('disabled', AtlasKtv.isBatchRunning() || (!batchSelectedTrackIds.size && !batchSelectedVideoIds.size));
        bar.querySelector('[data-batch-research]')?.toggleAttribute('disabled', researching || !batchSelectedTrackIds.size);
        document.querySelectorAll('[data-batch-track]').forEach(input => { input.checked = batchSelectedTrackIds.has(input.dataset.batchTrack); input.closest('.track-card').classList.toggle('batch-selected', input.checked); });
        document.querySelectorAll('[data-batch-video]').forEach(input => { input.checked = batchSelectedVideoIds.has(input.dataset.batchVideo); input.closest('[data-resource-id]').classList.toggle('batch-resource-selected', input.checked); });
        const orders = new Map();
        if (!editMode) AtlasKtv.batchChoices(results).forEach((choice,index)=>{
            choice.trackIds.forEach(id=>orders.set('track:'+id,index+1));
            choice.videoIds.forEach(id=>orders.set('video:'+id,index+1));
        });
        document.querySelectorAll('[data-batch-track], [data-batch-video]').forEach(input=>{
            const number = orders.get(input.dataset.batchTrack ? 'track:'+input.dataset.batchTrack : 'video:'+input.dataset.batchVideo);
            input.nextElementSibling.textContent = number || '';
            input.closest('label').classList.toggle('numbered-selection',!!number);
            input.setAttribute('aria-description',number ? `第 ${number} 首点歌` : '');
        });
    };
    bar.querySelector('[data-batch-select-all]').onclick = () => { selectAllBatchResults(results, editMode); refresh(); };
    if (editMode) bar.querySelector('[data-batch-select-all-resources]').onclick = () => { selectAllBatchResources(results); expandedVideos = [...new Set([...expandedVideos, ...results.map(result => result.track.id)])]; render(); };
    bar.querySelector('[data-batch-all]').onclick = () => { selectAllBatchResults(pagedResults, editMode); refresh(); };
    if (editMode) bar.querySelector('[data-batch-resources]').onclick = () => { pageResourceIds.forEach(id => batchSelectedVideoIds.add(id)); expandedVideos = [...new Set([...expandedVideos, ...pageIds])]; render(); };
    bar.querySelector('[data-batch-clear]').onclick = () => { batchSelectedTrackIds.clear(); batchSelectedVideoIds.clear(); refresh(); };
    if (editMode) {
        bar.querySelector('[data-batch-delete]').onclick = deleteBatchSelection;
        bar.querySelector('[data-batch-delete-tags]').onclick = showBatchTagRemoval;

    } else bar.querySelector('[data-batch-favorite]').onclick = page === 'favorites' ? removeBatchFavorites : addBatchFavorites;
    const cards = [...document.querySelectorAll('.track-card')];
    pagedResults.forEach((result, index) => {
        const card = cards[index], head = card?.querySelector('.track-head'); if (!head) return;
        const choice = document.createElement('label'); choice.className = 'batch-track-choice';
        choice.innerHTML = `<input type="checkbox" aria-label="选择歌曲 ${esc(result.track.title)}" data-batch-track="${esc(result.track.id)}"><span aria-hidden="true"></span>`;
        const selectable = selectableTrackIds.has(result.track.id);
        choice.querySelector('input').disabled = !selectable;
        choice.classList.toggle('batch-selection-disabled', !selectable);
        if (!selectable) choice.title = '没有可用资源，无法选择';
        choice.onclick = event => event.stopPropagation();
        const selectTrack = enabled => {
            if (enabled && !selectable) { refresh(); return; }
            if (enabled) { batchSelectedTrackIds.add(result.track.id); if (editMode) resourceIds(result).forEach(id => batchSelectedVideoIds.add(id)); }
            else { batchSelectedTrackIds.delete(result.track.id); resourceIds(result).forEach(id => batchSelectedVideoIds.delete(id)); }
            refresh();
        };
        choice.querySelector('input').onchange = event => selectTrack(event.target.checked);
        head.append(choice);
        card.classList.add('batch-selectable');
        card.classList.toggle('batch-unselectable', !selectable);
        card.addEventListener('click', event => {
            if (event.target.closest('button, a, input, label, textarea, select, [contenteditable]')) return;
            selectTrack(!batchSelectedTrackIds.has(result.track.id));
        });
        card.querySelectorAll('[data-resource-id]').forEach(row => {
            const play = row.querySelector('a.play');
            if (play) { const icon = document.createElement('span'); icon.className = 'play'; icon.textContent = play.textContent; icon.setAttribute('aria-hidden', 'true'); play.replaceWith(icon); }
            const info = row.querySelector('.video-info');
            const link = info?.querySelector('a.video-edit-link');
            if (link) { const parts = [...link.children]; link.replaceWith(...parts.map(part => { const textLink = link.cloneNode(false); textLink.append(part); return textLink; })); }

            const label = document.createElement('label'); label.className = 'batch-track-choice batch-resource-choice';
            label.innerHTML = `<input type="checkbox" aria-label="选择资源 ${esc(row.querySelector('strong')?.textContent || '')}" data-batch-video="${esc(row.dataset.resourceId)}"><span aria-hidden="true"></span>`;
            const selectable = resourceIds(result).includes(row.dataset.resourceId);
            label.querySelector('input').disabled = !selectable;
            label.classList.toggle('batch-selection-disabled', !selectable);
            if (!selectable) label.title = '资源不可用，无法选择';
            label.onclick = event => event.stopPropagation();
            label.querySelector('input').onchange = event => { event.target.checked && selectable ? batchSelectedVideoIds.add(row.dataset.resourceId) : batchSelectedVideoIds.delete(row.dataset.resourceId); refresh(); };
            row.append(label);
            row.addEventListener('click', event => {
                event.stopPropagation();
                if (event.target.closest('button, a, input, label, textarea, select, [contenteditable]')) return;
                if (!selectable) return;
                const id = row.dataset.resourceId;
                batchSelectedVideoIds.has(id) ? batchSelectedVideoIds.delete(id) : batchSelectedVideoIds.add(id);
                refresh();
            });
        });
    });
    refresh();
}


const dismissedTaskMemory=new Map();
function dismissedTaskIds(kind){if(!dismissedTaskMemory.has(kind)){let ids=[];try{const saved=JSON.parse(localStorage.getItem('atlas-dismissed-tasks-'+kind)||'[]');if(Array.isArray(saved))ids=saved.filter(id=>typeof id==='string');if(kind==='resource'){const legacy=localStorage.getItem('atlas-dismissed-resource-job-v2');if(legacy)ids.push(legacy);}}catch{}dismissedTaskMemory.set(kind,[...new Set(ids)]);}return dismissedTaskMemory.get(kind);}
function rememberDismissedTask(kind,id){const ids=[...new Set([...dismissedTaskIds(kind),id])];dismissedTaskMemory.set(kind,ids);try{localStorage.setItem('atlas-dismissed-tasks-'+kind,JSON.stringify(ids));}catch{}}

const serverDismissedTaskIds=new Map();
async function dismissFinishedTask(kind,id){
 if(!cloud.deleteFinishedTasks)throw new Error('服务器尚未支持删除任务，请刷新页面');
 const result=await cloud.deleteFinishedTasks(kind,[id],adminSession?.access_token);
 if(result?.protectedIds?.includes(id))throw new Error('任务仍在执行或暂停，不能删除');
 rememberDismissedTask(kind,id);
}
async function syncDismissedTasks(kind){
 if(typeof currentUser==='undefined'||!currentUser||!cloud.deleteFinishedTasks)return;
 const synced=serverDismissedTaskIds.get(kind)||new Set();
 const pending=dismissedTaskIds(kind).filter(id=>!synced.has(id));
 for(let offset=0;offset<pending.length;offset+=5000){
  const ids=pending.slice(offset,offset+5000);
  const result=await cloud.deleteFinishedTasks(kind,ids,adminSession?.access_token);
  ids.filter(id=>!result?.protectedIds?.includes(id)).forEach(id=>synced.add(id));
 }
 serverDismissedTaskIds.set(kind,synced);
}
