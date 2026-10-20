// Explicit collection import: only attach resources to existing songs.
function collectionMatches(title) {
    const exact = tracks.filter(track => norm(track.title) === norm(title));
    if (exact.length) return exact;
    return tracks.filter(track => window.NicokaraSearchRules.matchesSongTitle(title, track.title, true));
}

function collectionSearchKey(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
        .replace(/[（(][^）)]*(?:vocal|ハモリ|伴奏|原声|原聲)[^）)]*[）)]/giu, '')
        .replace(/[\p{P}\p{S}\s_]+/gu, '');
}

function collectionNameSimilarity(left, right) {
    if (!left || !right) return 0;
    if (left === right) return 1;
    if (left.includes(right) || right.includes(left)) return .9;
    const a = [...left], b = [...right];
    if (Math.min(a.length, b.length) < 3 || Math.max(a.length, b.length) > 200) return 0;
    let previous = Array.from({length:b.length + 1}, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) current[j] = Math.min(current[j-1]+1, previous[j]+1, previous[j-1]+(a[i-1] === b[j-1] ? 0 : 1));
        previous = current;
    }
    return 1 - previous[b.length] / Math.max(a.length, b.length);
}

function collectionCandidateAllowed(query,track) {
    const title=collectionSearchKey(track.title);
    return [...title].length!==1||collectionSearchKey(query)===title;
}
function collectionSearchCandidates(query,{automatic=false}={}) {
    if(typeof window!=='undefined'&&window.NicokaraNewResources?.sourceImportCandidates)return window.NicokaraNewResources.sourceImportCandidates(tracks,query,{automatic,versions:typeof versions==='undefined'?[]:versions});
    if(automatic)return [];
    const key = collectionSearchKey(query);
    if (!key) return [];
    return tracks.filter(track=>collectionCandidateAllowed(query,track)).map(track => {
        const names = [track.title];
        let score = 0, matchedName = '';
        names.forEach(name => { const similarity = collectionNameSimilarity(key, collectionSearchKey(name)); if (similarity > score) {score = similarity; matchedName = name;} });
        const matchedKey = collectionSearchKey(matchedName);
        const kind = key === matchedKey ? '精确匹配' : matchedKey.includes(key) || key.includes(matchedKey) ? '包含匹配' : '模糊匹配';
        return {track, score, matchedName, kind};
    }).filter(candidate => candidate.score >= .55).sort((a,b) => b.score - a.score || a.track.title.localeCompare(b.track.title)).slice(0,20);
}

function addCollectionResource(item, part, track) {
    const url = `https://www.bilibili.com/video/${item.bvid}/?p=${part.page}`;
    const songVersions = versions.filter(entry => entry.trackId === track.id);
    const versionIds = new Set(songVersions.map(entry => entry.id));
    if (window.NicokaraNewResources.isExistingResource(url, videos.filter(video => versionIds.has(video.songVersionId)))) return false;
    let version = songVersions.length === 1 ? songVersions[0] : songVersions.find(entry => entry.displayName === '待确认演唱者');
    if (!version) {
        version = {id:`version-collection-${Date.now()}-${versions.length}`,trackId:track.id,displayName:'待确认演唱者',tagIds:[],note:''};
        versions.push(version);
    }
    const video = {id:`video-collection-${Date.now()}-${videos.length}`,songVersionId:version.id,title:item.title+(item.parts?.length>1?` / ${part.part||'P'+part.page}`:''),sourceTitle:item.title,sourcePartTitle:part.part,sourceTags:window.NicokaraNewResources.videoSourceTags(item),url,platform:'Bilibili',duration:formatDuration(part.duration),uploader:item.author,uploaderId:item.uploaderId,tagIds:[],note:'',priority:Number(item.videoWeight) || 0,weightMetadata:item.weightMetadata,available:true};
    window.NicokaraNewResources.tagNewResources([video],videos,[track.title,...(track.aliases || [])]);
    markNewResource(video);
    pendingDurationResources.add(video);
    videos.push(video);
    return true;
}

function collectionImportPanel() {
    return `<section class="collection-import-panel"><header class="collection-import-heading"><strong>从视频导入</strong></header><div class="collection-import-body"><label for="collectionUrl">Bilibili 视频链接<input id="collectionUrl" type="url" placeholder="粘贴 Bilibili 视频链接"></label><button type="button" class="batch-search-button" id="collectionRead">读取视频与分P</button><small class="field-help" id="collectionStatus" role="status">按正式歌名自动匹配；未匹配的分P可手动匹配或取消。</small><div id="collectionResults" class="bilibili-search-results"></div><button type="button" class="batch-search-button" id="collectionConfirm" hidden>确认导入已匹配分P</button></div></section>`;
}

function updateCollectionResourceWeights(item) {
    const weight = Number(item.videoWeight);
    if (!Number.isFinite(weight) || weight < 0) return 0;
    let updated = 0;
    for (const video of videos) {
        if (video.id.startsWith('video-collection-') && Number(video.priority || 0) === 0 && !video.weightMetadata && String(video.url).includes(`/video/${item.bvid}/`)) {
            video.priority = weight;
            if(item.weightMetadata)video.weightMetadata=item.weightMetadata;
            updated++;
        }
    }
    if (updated) {rebuildIndexes();persistLibrary();}
    return updated;
}

async function backfillCollectionResourceWeights() {
    if (editMode || hasUnsavedEditChanges()) return;
    const bvids = [...new Set(videos.filter(video=>video.id.startsWith('video-collection-') && Number(video.priority || 0) === 0 && !video.weightMetadata).map(video=>String(video.url).match(/\/video\/(BV[0-9A-Za-z]{10})\//)?.[1]).filter(Boolean))];
    let updated = 0;
    for (const bvid of bvids) {
        if (editMode || hasUnsavedEditChanges()) break;
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-collection?url=${encodeURIComponent(`https://www.bilibili.com/video/${bvid}/`)}`, {signal:AbortSignal.timeout(20000)});
            const data = await response.json();
            if (editMode || hasUnsavedEditChanges()) break;
            if (response.ok && data.item?.bvid === bvid) updated += updateCollectionResourceWeights(data.item);
        } catch(error) { console.warn('合集权重补算暂未完成',bvid,error.message); }
    }
    if (updated && (page === 'library' || page === 'favorites') && !editMode) render();
}

function collectionResultsMarkup(rows) {
    const exact = [], pending = [];
    rows.forEach((row,index) => {
        const markup = `<article class="bilibili-search-item" data-collection-row="${index}"><div><strong>P${Number(row.part.page)} · ${esc(row.part.part)}</strong><small data-row-status>${row.trackId ? `已自动匹配：${esc(tracks.find(track=>track.id===row.trackId).title)}` : '未找到唯一匹配，以下为搜索候选，需手动确认'}</small><label>搜索歌曲<input data-match-search="${index}" placeholder="输入正式歌名，支持模糊搜索"></label><small data-match-summary="${index}" role="status"></small><div class="collection-song-candidates" data-match-candidates="${index}" aria-label="候选歌曲"></div></div><button type="button" data-match-cancel="${index}">取消此分P</button></article>`;
        (row.trackId ? exact : pending).push(markup);
    });
    return `${exact.length ? `<details class="collection-exact-matches"><summary>精确匹配 ${exact.length} 个分P（展开查看）</summary><small class="field-help">这些分P已自动选中，点击确认导入时会一并加入对应歌曲。</small><div class="collection-match-group">${exact.join('')}</div></details>` : ''}${pending.length ? `<section class="collection-pending-matches"><h3>需要确认 ${pending.length} 个分P</h3>${pending.join('')}</section>` : '<p class="field-help">全部分P已精确匹配，无需手动确认。可展开查看或直接确认导入。</p>'}`;
}

function bindCollectionImport() {
    const read = document.getElementById('collectionRead');
    if (!read) return;
    const status = document.getElementById('collectionStatus'), results = document.getElementById('collectionResults'), confirm = document.getElementById('collectionConfirm');
    let item, rows = [];
    read.onclick = async () => {
        read.disabled = true; confirm.hidden = true; results.innerHTML = ''; rows = []; status.textContent = '正在读取视频…';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-collection?url=${encodeURIComponent(document.getElementById('collectionUrl').value.trim())}`);
            const data = await response.json();
            if (!response.ok || !data.item) throw new Error(data.message || '视频读取失败');
            item = data.item;
            const updatedWeights = updateCollectionResourceWeights(item);
            rows = item.parts.map(part => { const matches = collectionMatches(part.part); return {part,trackId:matches.length === 1 ? matches[0].id : '',done:false}; });
            results.innerHTML = collectionResultsMarkup(rows);
            const fill = (index,query='') => {
                const row = rows[index], holder = results.querySelector(`[data-match-candidates="${index}"]`);
                const options = collectionSearchCandidates(query.trim() || row.part.part,{automatic:!query.trim()});
                const selected = tracks.find(track=>track.id===row.trackId);
                if (selected && !options.some(candidate=>candidate.track.id===selected.id)) options.unshift({track:selected,kind:'已选择',matchedName:selected.title});
                results.querySelector(`[data-match-summary="${index}"]`).textContent = options.length ? `显示 ${options.length} 个候选；模糊匹配仅供参考，请核对后点击歌曲。` : '没有找到候选歌曲，请尝试正式歌名或更短的关键词。';
                holder.innerHTML = options.map(({track,kind})=>`<button type="button" class="collection-song-candidate ${row.trackId === track.id ? 'selected' : ''}" data-candidate-track="${esc(track.id)}" aria-pressed="${row.trackId === track.id}"><span><strong>${esc(track.title)}</strong><small>${esc(versions.filter(version=>version.trackId===track.id).map(version=>version.displayName).join(' / ') || '演唱者待核对')}</small></span><span class="collection-match-kind">${kind}${kind === '模糊匹配' ? ' · 需确认' : ''}${row.trackId === track.id ? ' · 已选择' : ''}</span></button>`).join('');
                holder.querySelectorAll('[data-candidate-track]').forEach(button=>button.onclick=()=>{
                    row.trackId = button.dataset.candidateTrack;
                    const chosen = options.find(candidate=>candidate.track.id===row.trackId);
                    holder.closest('article').querySelector('[data-row-status]').textContent=`已手动选择：${chosen.track.title}（${chosen.kind}）`;
                    fill(index,query);
                });
            };
            rows.forEach((_,index)=>fill(index));
            results.querySelectorAll('[data-match-search]').forEach(input=>{
                let composing = false;
                input.oncompositionstart=()=>{composing=true;};
                input.oncompositionend=()=>{composing=false;fill(Number(input.dataset.matchSearch),input.value);};
                input.oninput=()=>{if(!composing)fill(Number(input.dataset.matchSearch),input.value);};
            });
            results.querySelectorAll('[data-match-cancel]').forEach(button=>button.onclick=()=>{const row=rows[Number(button.dataset.matchCancel)];row.done=true;button.closest('article').remove();});
            confirm.hidden = false;
            status.textContent = `读取 ${rows.length} 个分P，自动匹配 ${rows.filter(row=>row.trackId).length} 个，资源权重 ${Number(item.videoWeight || 0).toLocaleString()}。确认后加入对应歌曲；其余可继续手动匹配。${updatedWeights ? `已补算 ${updatedWeights} 个已导入分P的权重。` : ''}`;
        } catch(error) {status.textContent=error.message;} finally {read.disabled=false;}
    };
    confirm.onclick = () => {
        let added=0,existing=0;
        rows.forEach((row,index)=>{
            if(row.done || !row.trackId) return;
            const track=tracks.find(entry=>entry.id===row.trackId);
            if(!track) return;
            if(addCollectionResource(item,row.part,track)) added++; else existing++;
            row.done=true;
            const article=results.querySelector(`[data-collection-row="${index}"]`);
            article.querySelector('[data-row-status]').textContent=`已处理：${track.title}`;
            article.querySelectorAll('input,select,button').forEach(control=>control.disabled=true);
        });
        if(added){ensureVocalTagDefinitions();rebuildIndexes();persistLibrary();}
        status.textContent=`新增 ${added} 个资源，${existing} 个已存在；剩余 ${rows.filter(row=>!row.done).length} 个分P待手动匹配或取消。`;
        confirm.hidden=rows.every(row=>row.done);
    };
}
