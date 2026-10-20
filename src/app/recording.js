// Recording, search and CSV import.
// Browser application: recording. See src/app/README.md.
function findTrackForImport(title) { const key = norm(title); return tracks.find(track => norm(track.title) === key || (track.aliases || []).some(alias => norm(alias) === key)); }
function parseNewPerformers(value) { return [...new Set(String(value || '').split('、').map(name => name.trim()).filter(Boolean))]; }
function newPerformerTags(names) {
    if(names.length)return names.map(ensurePerformer);
    let placeholder=tags.find(t=>t.id==='performer-unadded');
    if(!placeholder){placeholder={id:'performer-unadded',name:'未添加',category:'performer',scope:'songVersion'};tags.push(placeholder);}
    return [placeholder];
}

function newSongEntryTags(value, category) {
    return parseNewPerformers(value).map(name => {
        let found = tags.find(item => item.scope === 'track' &&
            (item.category === category || (category === '系列与组合' && item.category === 'シリーズ')) &&
            [item.name, ...(item.aliases || [])].some(alias => norm(alias) === norm(name)));
        if (!found) {
            found = {id:`song-entry-${Date.now()}-${tags.length}`, name, scope:'track', category};
            tags.push(found);
        }
        return found.id;
    });
}

function addSongsToLibrary(records) {
    let added = 0, existing = 0, pending = 0;
    for (const record of records) {
        const title = record.title.trim(), performerNames = parseNewPerformers(record.performer), performer=performerNames.join('、');
        if (!title) continue;
        if (!tags.some(item => item.id === 'new-recorded-song'))
            tags.push({id:'new-recorded-song', name:'新录入的歌曲', scope:'track', category:'收录状态'});
        const songTagIds = [...newSongEntryTags(record.project, '企划'), ...newSongEntryTags(record.group, '系列与组合')];
        const track = {id:`LOCAL-${Date.now()}-${tracks.length}`, title, aliases:[], note:'', tagIds:[...new Set(['new-recorded-song', ...songTagIds])], additionalIds:[]};
        const performerTags = newPerformerTags(performerNames);
        window.NicokaraImportReview.append(importReviewData(),track);
        if(track.importReview?.status==='pending')pending++;
        versions.push({id:`version-${track.id}`, trackId:track.id, displayName:performer, tagIds:[...new Set(performerTags.map(t=>t.id))], note:''});
        added++;
    }
    if (added) { rebuildIndexes(); persistLibrary(); }
    return {added, existing, pending};
}

function bindSongEntry() {
    const title = document.getElementById('aTitle'), performer = document.getElementById('aPerformer');
    if (!title || !performer) return;
    const button = document.getElementById('bilibiliSearchButton'), status = document.getElementById('bilibiliSearchStatus'), saved = document.getElementById('adminSaved');
    const multi = document.getElementById('adminMultiImport'), single = document.querySelector('[data-admin-single]'), batch = document.querySelector('[data-admin-batch]');
    multi.onchange = () => { single.hidden = multi.checked; batch.hidden = !multi.checked; multi.setAttribute('aria-expanded', String(multi.checked)); saved.hidden = true; };
    document.querySelectorAll('[data-entry-mode]').forEach(tab => tab.onclick = () => {
        multi.checked = tab.dataset.entryMode === 'batch';
        multi.onchange();
        document.querySelectorAll('[data-entry-mode]').forEach(button => button.setAttribute('aria-pressed', String(button === tab)));
    });
    const report = records => {
        const result = addSongsToLibrary(records);
        if (result.added) refreshResourceSongList();
        saved.textContent = `已添加 ${result.added} 首歌曲${result.pending ? `，其中 ${result.pending} 首同名歌曲待核对` : ''}。新增歌曲已标记“新录入的歌曲”。`;
        saved.hidden = false;
        if(result.pending)showImportReviews();
        return result;
    };
    button.onclick = () => {
        if (!title.value.trim()) { status.textContent = '请填写歌名；歌手可留空，多位歌手用「、」分隔。'; title.focus(); return; }
        const project = document.getElementById('aProject'), group = document.getElementById('aGroup');
        const result = report([{title:title.value, performer:performer.value, project:project.value, group:group.value}]);
        if (result.added) { title.value = ''; performer.value = ''; project.value = ''; group.value = ''; }
        status.textContent = '歌手可留空，多位歌手用「、」分隔。';
    };
    [title, performer, document.getElementById('aProject'), document.getElementById('aGroup')].forEach(input => input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); button.click(); } });
    const file = document.getElementById('batchCsvFile'), preview = document.getElementById('batchCsvPreview'), batchButton = document.getElementById('batchCsvImport'), batchStatus = document.getElementById('batchSongStatus');
    let records = [];
    const load = selected => {
        if (!selected) return;
        records = []; batchButton.disabled = true;
        const reader = new FileReader();
        reader.onload = () => { records = parseSongCsv(String(reader.result || '')); preview.textContent = records.length ? `已读取 ${records.length} 首歌曲` : '没有有效数据，请检查歌曲名称列；歌手/乐队、企划、组合可留空。'; batchButton.disabled = !records.length; };
        reader.onerror = () => { preview.textContent = '文件读取失败'; };
        reader.readAsText(selected, 'utf-8');
    };
    file.onchange = () => load(file.files?.[0]);
    const dropzone = file.closest('.csv-file-button');
    dropzone.ondragover = event => { event.preventDefault(); dropzone.classList.add('drag-over'); };
    dropzone.ondragleave = () => dropzone.classList.remove('drag-over');
    dropzone.ondrop = event => { event.preventDefault(); dropzone.classList.remove('drag-over'); load([...event.dataTransfer.files].find(item => item.name.toLowerCase().endsWith('.csv'))); };
    let importing=false,paused=false;
    const pauseButton=document.createElement('button');pauseButton.type='button';pauseButton.className='batch-search-button';pauseButton.textContent='暂停添加';pauseButton.hidden=true;batchButton.after(pauseButton);
    pauseButton.onclick=()=>{paused=!paused;pauseButton.textContent=paused?'继续添加':'暂停添加';batchStatus.textContent=paused?'已暂停，继续后接着添加剩余歌曲。':'正在继续添加歌曲…';};
    batchButton.onclick = async () => {
        if(importing)return;
        if (!records.length) return;
        const selected=records.slice();let completed=0,added=0,pending=0;
        importing=true;paused=false;batchButton.disabled=true;file.disabled=true;pauseButton.hidden=false;
        try{
          while(completed<selected.length){
            while(paused)await new Promise(resolve=>setTimeout(resolve,100));
            const result=addSongsToLibrary(selected.slice(completed,completed+10));added+=result.added;pending+=result.pending;completed=Math.min(selected.length,completed+10);
            batchStatus.textContent=`已处理 ${completed} / ${selected.length} 首歌曲`;
            await new Promise(resolve=>setTimeout(resolve,0));
          }
          refreshResourceSongList();saved.textContent=`已添加 ${added} 首歌曲${pending?'，其中 '+pending+' 首同名歌曲待核对':''}。`;saved.hidden=false;if(pending)showImportReviews();
        }finally{importing=false;file.disabled=false;pauseButton.hidden=true;}
        records = []; file.value = ''; preview.textContent = '尚未选择文件'; batchButton.disabled = true;
        batchStatus.textContent = '新增歌曲自动标记“新录入的歌曲”。';
    };
}

function inferPerformer(title, songTitle) {
    const cleaned = cleanBilibiliTitle(title), parts = cleaned.split(/\s+[-–—]\s+/).map(value => value.trim()).filter(Boolean), songKey = norm(songTitle);
    if (parts.length > 1) {
        const candidate = norm(parts[0]).includes(songKey) ? parts.slice(1).join(' - ') : parts.slice(0, -1).join(' - ');
        const value = candidate.replace(/[（(].*?[）)]/g, '').trim();
        if (value && norm(value) !== songKey)
            return value;
    }
    return '待确认演唱者';
}

function ensurePerformer(name) {
    let performer = tags.find(item => item.id.startsWith('performer-') && item.scope === 'songVersion' && norm(item.name) === norm(name));
    if (!performer) {
        performer = { id: `performer-auto-${Date.now()}-${tags.length}`, name, scope: 'songVersion', category:'performer' };
        tags.push(performer);
    }
    return performer;
}

function tagsFromVideoTitle(title) { const split = title.lastIndexOf(' / '); return window.NicokaraVocalTags.inferVideoTags(split < 0 ? title : title.slice(0, split), split < 0 ? '' : title.slice(split + 3)); }

function importSearchCandidates(songTitle, items, performer) {
    const entries = [];
    let targetTrackId=null,rejected=0;
    for (const item of items) {
        const result = autoImportBilibili(songTitle, item, null, performer,targetTrackId);
        if(!result.accepted){rejected++;continue;}
        if(result.track)targetTrackId=result.track.id;
        entries.push({ item, accepted: result.accepted, added: result.added.length });
    }
    return { entries, rejected, added: entries.reduce((sum, entry) => sum + entry.added, 0) };
}

function importCandidateMarkup(entries) { return entries.map(({ item, accepted, added }) => `<article class="bilibili-search-item simple-import-result"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知UP主')} · ${accepted} 个分P通过筛选</small></div><span class="auto-imported-state">${added ? `新增 ${added} 个资源${accepted > added ? `，${accepted - added} 个已存在` : ''}` : '已存在，无新增'}</span></article>`).join(''); }

let durationCallbackId = 0;

function fetchBilibiliPages(bvid) {
    return new Promise((resolve, reject) => {
        const callback = `nicokaraDuration${Date.now()}_${++durationCallbackId}`, script = document.createElement('script');
        const cleanup = () => { clearTimeout(timer); script.remove(); delete window[callback]; };
        const timer = setTimeout(() => { cleanup(); reject(new Error('读取时长超时')); }, 10000);
        window[callback] = result => { cleanup(); const pages = result?.data?.pages; result?.code === 0 && Array.isArray(pages) ? resolve(pages) : reject(new Error('时长接口返回异常')); };
        script.onerror = () => { cleanup(); reject(new Error('时长接口不可用')); };
        script.referrerPolicy = 'no-referrer';
        script.src = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}&jsonp=jsonp&callback=${callback}`;
        document.head.appendChild(script);
    });
}

async function fillSearchDurations(items) {
    await Promise.all(items.map(async (item) => {
        if(item.metadataComplete===false)return;
        if (item.parts?.length && item.parts.every(part => part.duration))
            return;
        if (!item.parts?.length && item.duration)
            return;
        try {
            const pages = await fetchBilibiliPages(item.bvid);
            const previous = item.parts || [];
            if (!pages.length)
                return;
            item.parts = pages.map((part, index) => { const page = Number(part.page) || index + 1, old = previous.find(entry => Number(entry.page) === page); return { ...old, page, part: part.part || old?.part || '', duration: part.duration > 0 ? formatDuration(part.duration) : old?.duration || '' }; });
            if (!item.duration && pages.every(part => part.duration > 0))
                item.duration = formatDuration(pages.reduce((total, part) => total + Number(part.duration), 0));
        }
        catch (error) {
            console.warn('无法补取视频时长', item.bvid, error.message);
        }
    }));
}

async function readBilibiliSearchResponse(response) {
    const data = await response.json();
    if(data.incomplete)showEditNotice('部分视频目录获取失败，已排除这些候选；请稍后重试。');
    await fillSearchDurations(data.items || []);
    await Promise.all((data.items || []).map(async (item) => {
        if (item.tags !== undefined || item.tag !== undefined)
            return;
        try {
            const tagsResponse = await fetch(`https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(item.bvid)}`, { signal: AbortSignal.timeout(8000) });
            const result = await tagsResponse.json();
            if (result.code !== 0 || !Array.isArray(result.data))
                throw new Error('标签返回异常');
            item.tags = result.data.map(tag => tag.tag_name);
        }
        catch (error) {
            item.tagsUnavailable = true;
            console.warn('视频标签无法获取，仅使用已获取的标题和分P', item.bvid, error.message);
        }
    }));
    if ((data.items || []).some(item => item.tagsUnavailable))
        showEditNotice('部分视频的 B站标签未能获取（可能是接口或跨域限制）。这些候选暂按标题和分P筛选，未重新处理任何旧资源。');
    return data;
}

function markNewResource(video) {
    if (!tags.some(tag => tag.id === 'pending-review')) tags.push({id:'pending-review',name:'待审核',scope:'video'});
    video.reviewEligible = true;
    video.tagIds = [...new Set([...(video.tagIds || []), 'pending-review'])];
}

function autoImportBilibili(songTitle, item, selectedParts = null, providedPerformer = '', targetTrackId = null) {
    const rules = window.NicokaraNewResources;
    const targetTrack = targetTrackId ? tracks.find(entry => entry.id === targetTrackId) : null;
    const targetVersions = new Set(versions.filter(entry => entry.trackId === targetTrack?.id).map(entry => entry.id));
    const sourcePlan=targetTrack?rules.planSourceImport(tracks,item,versions):null;
    const selectedPages=selectedParts&&new Set(selectedParts.map(p=>Number(p.page)||1));
    const prepared=targetTrack?rules.prepareAssignedResourceParts(targetTrack.id,item,sourcePlan):rules.prepareNewResourceParts(songTitle,item,selectedParts);
    const candidates = prepared.filter(part => (!selectedPages||selectedPages.has(Number(part.page)||1))&&!rules.isExistingResource(part.url, videos.filter(video => targetVersions.has(video.songVersionId))));
    if (!candidates.length)
        return { track: targetTrack||findTrackForImport(songTitle), version: null, createdTrack: false, added: [], accepted:prepared.length };
    let track = targetTrack, createdTrack = false;
    if (targetTrackId && !track)
        throw new Error('目标歌曲已不存在');
    if (!track) {
        track = { id: `LOCAL-${Date.now()}-${tracks.length}`, title: songTitle, aliases: [], note: '', tagIds: [], additionalIds: [] };
        window.NicokaraImportReview.append(importReviewData(),track);
        createdTrack = true;
    }
    const performerNames=parseNewPerformers(providedPerformer);
    const performerName = performerNames.join('、');
    let version = targetTrack ? versions.find(entry=>entry.id===candidates[0].versionId) : versions.find(entry => entry.trackId === track.id && norm(entry.displayName) === norm(performerName));
    if (!version && !targetTrack) {
        const performers = newPerformerTags(performerNames);
        version = { id: `version-${track.id}-${Date.now()}`, trackId: track.id, displayName: performerName, tagIds: [...new Set(performers.map(t=>t.id))], note: '' };
        versions.push(version);
    }
    const multi = item.parts?.length > 1;
    const addedVideos = candidates.map(part => ({ id: `video-auto-${Date.now()}-${Number(part.page) || 1}-${videos.length}-${Math.random().toString(36).slice(2)}`, songVersionId: targetTrack?part.versionId:version.id, title: item.title + (multi ? ` / ${part.part || 'P' + part.page}` : ''), sourceTitle: item.title, sourcePartTitle: part.part || '', sourceTags: part.sourceTags, url: part.url, platform: 'Bilibili', duration: part.duration || (multi ? '' : item.duration) || '', tagIds: [], note: '', uploader: item.author || '', uploaderId: /^[1-9][0-9]*$/.test(String(item.uploaderId ?? '')) ? String(item.uploaderId) : null, priority: Number(item.videoWeight || 0), weightMetadata:item.weightMetadata, available: true }));
    rules.tagNewResources(addedVideos, videos, [track.title, ...(track.aliases || [])]);
    addedVideos.forEach(video => pendingDurationResources.add(video));
    videos.push(...addedVideos);
    ensureVocalTagDefinitions();
    addedVideos.forEach(markNewResource);
    rebuildIndexes();
    persistLibrary();
    return { track, version, createdTrack, added: addedVideos.map(video => video.url),accepted:prepared.length };
}

function bindAutoAdmin() {
    const titleInput = document.getElementById('aTitle'), searchButton = document.getElementById('bilibiliSearchButton'), searchStatus = document.getElementById('bilibiliSearchStatus'), searchResults = document.getElementById('bilibiliSearchResults'), saved = document.getElementById('adminSaved');
    if (!titleInput || !searchButton)
        return;
    const search = async () => {
        const keyword = titleInput.value.trim();
        if (!keyword) {
            searchStatus.textContent = '请先输入歌曲名称';
            titleInput.focus();
            return;
        }
        searchButton.disabled = true;
        saved.hidden = true;
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        const existing = findTrackForImport(keyword);
        searchStatus.textContent = existing ? '正在搜索；录入同名歌曲后需核对是否合并' : '正在搜索，将自动建立新歌曲';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(keyword)}&spec=4`), data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success)
                throw new Error(data.message || '搜索失败');
            const items = data.items || [];
            searchStatus.textContent = items.length ? `找到 ${items.length} 个 Nicokara 候选${existing ? `，目标：${existing.id}` : ''}` : '没有找到符合录入规范的 Nicokara 结果';
            searchResults.innerHTML = items.map((item, index) => `<article class="bilibili-search-item"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知UP主')} · ${esc(item.duration || '未知时长')} · 权重 ${Number(item.videoWeight || 0).toLocaleString()}</small></div><a href="${esc(item.url)}" target="_blank" rel="noreferrer">预览</a><button type="button" data-auto-import="${index}">自动录入</button></article>`).join('');
            searchResults.hidden = !items.length;
            searchResults.querySelectorAll('[data-auto-import]').forEach(button => button.onclick = () => {
                const item = items[Number(button.dataset.autoImport)], result = autoImportBilibili(keyword, item);
                if (!result.added.length) {
                    saved.textContent = result.accepted?'该视频已经存在，没有重复录入':'无法唯一确定歌曲归属或演唱版本，未自动录入';
                    saved.hidden = false;
                    return;
                }
                button.disabled = true;
                button.textContent = '已录入';
                saved.textContent = `✓ 已录入 ${result.track.id} · ${result.track.title} / ${result.version.displayName}，新增 ${result.added.length} 个视频资源`;
                saved.hidden = false;
                searchStatus.textContent = '录入完成，可继续选择其他候选';
                if(result.track.importReview?.status==='pending')showImportReviews();
            });
        }
        catch (error) {
            searchStatus.textContent = `搜索失败：${error.message}${location.protocol === 'file:' ? '（请确认本机搜索服务已启动）' : ''}`;
        }
        finally {
            searchButton.disabled = false;
        }
    };
    searchButton.onclick = search;
    titleInput.onkeydown = event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            search();
        }
    };
}

function bindAdmin() {
    const chosen = {};
    document.querySelectorAll('[data-admin-tag]').forEach(button => button.onclick = () => {
        const group = button.dataset.group;
        if (button.dataset.multi) {
            button.classList.toggle('selected');
            chosen[group] = [...document.querySelectorAll(`[data-group="${group}"].selected`)].map(x => x.dataset.adminTag);
        }
        else {
            document.querySelectorAll(`[data-group="${group}"]`).forEach(x => x.classList.remove('selected'));
            button.classList.add('selected');
            chosen[group] = button.dataset.adminTag;
        }
    });
    const form = document.getElementById('unifiedForm');
    if (!form)
        return;
    const urlInput = document.getElementById('aUrl'), searchButton = document.getElementById('bilibiliSearchButton'), searchStatus = document.getElementById('bilibiliSearchStatus'), searchResults = document.getElementById('bilibiliSearchResults');
    searchButton.onclick = async () => {
        const keyword = document.getElementById('aTitle').value.trim();
        if (!keyword) {
            searchStatus.textContent = '请先输入歌曲名称';
            document.getElementById('aTitle').focus();
            return;
        }
        searchButton.disabled = true;
        searchStatus.textContent = '正在搜索 Bilibili，请稍候…';
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(keyword)}`), data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success)
                throw new Error(data.message || '搜索失败');
            const items = data.items || [];
            searchStatus.textContent = items.length ? `找到 ${items.length} 个候选，点击“填入”选择视频` : '没有找到匹配结果';
            searchResults.innerHTML = items.map((item, index) => `<article class="bilibili-search-item"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知UP主')} · ${esc(item.duration || '未知时长')} · ${Number(item.play || 0).toLocaleString()} 播放</small></div><a href="${esc(item.url)}" target="_blank" rel="noreferrer">预览</a><button type="button" data-use-bilibili-result="${index}">填入</button></article>`).join('');
            searchResults.hidden = !items.length;
            searchResults.querySelectorAll('[data-use-bilibili-result]').forEach(button => button.onclick = () => { const item = items[Number(button.dataset.useBilibiliResult)]; urlInput.value = item.url; document.getElementById('aVideoTitle').value = cleanBilibiliTitle(item.title) || item.title; document.getElementById('aDuration').value = item.duration || ''; searchStatus.textContent = `已选择：${item.title}`; parseBilibili(item.url); });
        }
        catch (error) {
            searchStatus.textContent = `搜索失败：${error.message}${location.protocol === 'file:' ? '（请确认本机搜索服务已启动）' : ''}`;
        }
        finally {
            searchButton.disabled = false;
        }
    };
    urlInput.addEventListener('change', () => parseSharedBilibili(urlInput.value));
    urlInput.addEventListener('paste', e => { e.preventDefault(); parseSharedBilibili(e.clipboardData.getData('text')); });
    form.onsubmit = e => {
        e.preventDefault();
        const status = document.getElementById('adminStatus'), performerNames = parseNewPerformers(document.getElementById('aPerformer').value);
        const performerTags = performerNames.length ? performerNames.map(name => {
            let found = tags.find(t => t.scope === 'songVersion' && norm(t.name) === norm(name));
            if (!found) {
                found = { id: `performer-${Date.now()}-${tags.length}`, name, scope: 'songVersion' };
                tags.push(found);
            }
            return found;
        }) : newPerformerTags([]);
        const stamp = Date.now(), trackId = 'track-' + stamp, versionId = 'version-' + stamp;
        window.NicokaraImportReview.append(importReviewData(),{ id: trackId, title: document.getElementById('aTitle').value.trim(), aliases: [], note: '', tagIds: [] });
        versions.push({ id: versionId, trackId, displayName: performerNames.join('、'), tagIds: [...performerTags.map(x => x.id), ...(chosen.versionType ? [chosen.versionType] : [])], note: '' });
        if (!tags.some(tag => tag.id === 'pending-review')) tags.push({id:'pending-review',name:'待审核',scope:'video'});
        videos.push({ id: 'video-' + stamp, songVersionId: versionId, title: document.getElementById('aVideoTitle').value.trim() || bilibiliFallback(urlInput.value), url: urlInput.value.trim(), platform: 'Bilibili', reviewEligible: true, tagIds: ['pending-review', chosen.vocal || 'vocal-unmarked', ...(chosen.length ? [chosen.length] : []), ...(chosen.videoType ? [chosen.videoType] : [])] });
        rebuildIndexes();
        persistLibrary();
        const saved = document.getElementById('adminSaved');
        saved.hidden = false;
        saved.textContent = `✓ 已保存「${document.getElementById('aTitle').value.trim()}」及其 Nicokara 资源。`;
        status.textContent = '必填信息完整';
        form.reset();
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        searchStatus.textContent = '输入歌曲名称后，从 Bilibili 实时查找 Nicokara 视频';
        document.querySelectorAll('[data-admin-tag]').forEach(x => x.classList.remove('selected'));
        Object.keys(chosen).forEach(x => delete chosen[x]);
        if(tracks.find(t=>t.id===trackId)?.importReview?.status==='pending')showImportReviews();
    };
    bindBatch();
}

function bindAdminWorkspace() {
    const dropzone = document.querySelector('[data-admin-tag-drop]');
    if (!dropzone)
        return;
    const refreshTags = () => { const holder = dropzone.querySelector('span'), chosen = adminImportTagIds.map(id => tag(id)).filter(Boolean); holder.innerHTML = chosen.length ? chosen.map(item => `<button type="button" data-remove-admin-tag="${esc(item.id)}">${esc(item.name)} ×</button>`).join('') : '从左侧拖入标签（可选）'; holder.querySelectorAll('[data-remove-admin-tag]').forEach(button => button.onclick = () => { adminImportTagIds = adminImportTagIds.filter(id => id !== button.dataset.removeAdminTag); refreshTags(); }); };
    document.querySelectorAll('[data-admin-drag-tag]').forEach(button => button.ondragstart = event => { event.dataTransfer.setData('text/plain', button.dataset.adminDragTag); event.dataTransfer.effectAllowed = 'copy'; });
    dropzone.ondragover = event => { event.preventDefault(); dropzone.classList.add('drag-over'); };
    dropzone.ondragleave = () => dropzone.classList.remove('drag-over');
    dropzone.ondrop = event => {
        event.preventDefault();
        dropzone.classList.remove('drag-over');
        const id = event.dataTransfer.getData('text/plain');
        if (tag(id) && !adminImportTagIds.includes(id))
            adminImportTagIds.push(id);
        refreshTags();
    };
    refreshTags();
    const single = document.querySelector('[data-admin-single]'), batch = document.querySelector('[data-admin-batch]');
    document.querySelectorAll('[data-admin-mode]').forEach(button => button.onclick = () => { const isBatch = button.dataset.adminMode === 'batch'; document.querySelectorAll('[data-admin-mode]').forEach(item => item.classList.toggle('active', item === button)); single.hidden = isBatch; batch.hidden = !isBatch; });
    const batchButton = document.getElementById('batchSongSearch'), batchInput = document.getElementById('batchSongTitles'), batchStatus = document.getElementById('batchSongStatus'), saved = document.getElementById('adminSaved');
    if (!batchButton)
        return;
    batchButton.onclick = async () => {
        const titles = [...new Set(batchInput.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
        if (!titles.length) {
            batchStatus.textContent = '请至少输入一首歌曲名称';
            batchInput.focus();
            return;
        }
        batchButton.disabled = true;
        saved.hidden = true;
        let completed = 0, addedSongs = 0, addedResources = 0;
        const failures = [];
        for (const title of titles) {
            batchStatus.textContent = `正在处理 ${completed + 1} / ${titles.length}：${title}`;
            try {
                const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(title)}&spec=5`), data = await readBilibiliSearchResponse(response);
                if (!response.ok || !data.success)
                    throw new Error(data.message || '搜索失败');
                const item = (data.items || [])[0];
                if (!item) {
                    failures.push(`${title}（无候选）`);
                    completed++;
                    continue;
                }
                const result = autoImportBilibili(title, item);
                if (result.added.length) {
                    addedSongs++;
                    addedResources += result.added.length;
                }
            }
            catch (error) {
                failures.push(`${title}（${error.message}）`);
            }
            completed++;
        }
        batchStatus.textContent = `处理完成：${completed} 首，成功新增 ${addedSongs} 首歌曲、${addedResources} 个资源${failures.length ? `；未录入 ${failures.length} 首` : ''}`;
        saved.textContent = failures.length ? `未录入：${failures.join('、')}` : `✓ ${titles.length} 首歌曲批量录入完成`;
        saved.hidden = false;
        batchButton.disabled = false;
    };
}

function parseCsvRow(line) {
    const cells = [];
    let value = '', quoted = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '"') {
            if (quoted && line[index + 1] === '"') {
                value += '"';
                index++;
            }
            else
                quoted = !quoted;
        }
        else if (char === ',' && !quoted) {
            cells.push(value.trim());
            value = '';
        }
        else
            value += char;
    }
    cells.push(value.trim());
    return cells;
}

function parseSongCsv(text) {
    const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim()).map(parseCsvRow);
    if (rows.length && /歌曲|歌名|title/i.test(rows[0][0]))
        rows.shift();
    return rows.map(row => ({ title: (row[0] || '').trim(), performer: (row[1] || '').trim(), project: (row[2] || '').trim(), group: (row[3] || '').trim() })).filter(row => row.title);
}

function bindAutoAdminV2() {
    const titleInput = document.getElementById('aTitle'), performerInput = document.getElementById('aPerformer'), searchButton = document.getElementById('bilibiliSearchButton'), searchStatus = document.getElementById('bilibiliSearchStatus'), searchResults = document.getElementById('bilibiliSearchResults'), saved = document.getElementById('adminSaved');
    if (!titleInput || !performerInput || !searchButton)
        return;
    const single = document.querySelector('[data-admin-single]'), batch = document.querySelector('[data-admin-batch]');
    const multiOption = document.getElementById('adminMultiImport');
    if (multiOption) {
        multiOption.onchange = () => {
            single.hidden = multiOption.checked;
            batch.hidden = !multiOption.checked;
            multiOption.setAttribute('aria-expanded', String(multiOption.checked));
            saved.hidden = true;
        };
    }
    let items = [];
    const search = async () => {
        const songTitle = titleInput.value.trim(), performer = performerInput.value.trim();
        if (!songTitle || !performer) {
            searchStatus.textContent = '歌曲名称和歌手均为必填项';
            (!songTitle ? titleInput : performerInput).focus();
            return;
        }
        searchButton.disabled = true;
        saved.hidden = true;
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        searchStatus.textContent = '正在搜索 Bilibili…';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(songTitle)}&spec=5`), data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success)
                throw new Error(data.message || '搜索失败');
            items = data.items || [];
            searchStatus.textContent = items.length ? `找到 ${items.length} 个候选，请选择一个录入` : '没有找到符合录入规范的结果';
            searchResults.innerHTML = items.map((item, index) => `<article class="bilibili-search-item simple-import-result"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知UP主')} · ${esc(item.duration || '未知时长')}</small></div><button type="button" data-v3-import="${index}">录入</button></article>`).join('');
            searchResults.hidden = !items.length;
            searchResults.querySelectorAll('[data-v3-import]').forEach(button => button.onclick = () => { const result = autoImportBilibili(songTitle, items[Number(button.dataset.v3Import)], null, performer); button.disabled = true; button.textContent = result.added.length ? '已录入' : '已存在'; saved.textContent = result.added.length ? `✓ 已录入「${songTitle}」/ ${performer}，新增 ${result.added.length} 个资源。请前往“编辑”补充标签，或修改、删除内容。` : '该候选资源已经存在；如需调整，请前往“编辑”。'; saved.hidden = false; });
        }
        catch (error) {
            searchStatus.textContent = `搜索失败：${error.message}${location.protocol === 'file:' ? '（请确认本机搜索服务已启动）' : ''}`;
        }
        finally {
            searchButton.disabled = false;
        }
    };
    searchButton.onclick = search;
    [titleInput, performerInput].forEach(input => input.onkeydown = event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            search();
        }
    });
    const fileInput = document.getElementById('batchCsvFile'), preview = document.getElementById('batchCsvPreview'), importButton = document.getElementById('batchCsvImport'), batchStatus = document.getElementById('batchSongStatus');
    let records = [];
    fileInput.onchange = () => {
        const file = fileInput.files?.[0];
        if (!file)
            return;
        const reader = new FileReader();
        reader.onload = () => { records = parseSongCsv(String(reader.result || '')); preview.innerHTML = records.length ? `<strong>已读取 ${records.length} 首歌曲</strong>${records.slice(0, 8).map(row => `<span>${esc(row.title)} · ${esc(row.performer)}</span>`).join('')}${records.length > 8 ? `<small>另有 ${records.length - 8} 首…</small>` : ''}` : '没有读取到有效数据，请使用 CSV 模板（歌名必填，其他列可留空）'; importButton.disabled = !records.length; };
        reader.onerror = () => { preview.textContent = 'CSV 文件读取失败'; records = []; importButton.disabled = true; };
        reader.readAsText(file, 'utf-8');
    };
    importButton.onclick = async () => {
        if (!records.length)
            return;
        importButton.disabled = true;
        saved.hidden = true;
        let addedSongs = 0, addedResources = 0;
        const failures = [];
        for (let index = 0; index < records.length; index++) {
            const record = records[index];
            batchStatus.textContent = `正在处理 ${index + 1} / ${records.length}：${record.title}`;
            try {
                const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(record.title)}&spec=5`), data = await readBilibiliSearchResponse(response);
                if (!response.ok || !data.success)
                    throw new Error(data.message || '搜索失败');
                const item = (data.items || [])[0];
                if (!item) {
                    failures.push(`${record.title}（无候选）`);
                    continue;
                }
                const result = autoImportBilibili(record.title, item, null, record.performer);
                if (result.added.length) {
                    addedSongs++;
                    addedResources += result.added.length;
                }
            }
            catch (error) {
                failures.push(`${record.title}（${error.message}）`);
            }
        }
        batchStatus.textContent = `处理完成：新增 ${addedSongs} 首歌曲、${addedResources} 个资源${failures.length ? `，${failures.length} 首未录入` : ''}`;
        saved.textContent = failures.length ? `未录入：${failures.join('、')}。已录入内容请前往“编辑”补充标签或修改。` : '✓ 批量录入完成。请前往“编辑”补充标签，或修改、删除内容。';
        saved.hidden = false;
        importButton.disabled = false;
    };
}

window.bindRecordingV3 = bindAutoAdminV2;

window.parseSongCsv = parseSongCsv;

function bindAutoImportAll() {
    const titleInput = document.getElementById('aTitle'), performerInput = document.getElementById('aPerformer'), searchButton = document.getElementById('bilibiliSearchButton'), searchStatus = document.getElementById('bilibiliSearchStatus'), searchResults = document.getElementById('bilibiliSearchResults'), saved = document.getElementById('adminSaved');
    if (!titleInput || !performerInput || !searchButton)
        return;
    searchButton.textContent = '搜索并录入全部';
    const searchAll = async () => {
        const songTitle = titleInput.value.trim(), performer = performerInput.value.trim();
        if (!songTitle || !performer) {
            searchStatus.textContent = '歌曲名称和歌手均为必填项';
            (!songTitle ? titleInput : performerInput).focus();
            return;
        }
        searchButton.disabled = true;
        saved.hidden = true;
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        searchStatus.textContent = '正在搜索并录入全部符合规范的资源…';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(songTitle)}&spec=5`), data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success)
                throw new Error(data.message || '搜索失败');
            const items = data.items || [], report = importSearchCandidates(songTitle, items, performer);
            searchResults.innerHTML = importCandidateMarkup(report.entries);
            searchResults.hidden = !report.entries.length;
            searchStatus.textContent = `搜索返回 ${items.length} 个候选，${report.entries.length} 个通过筛选，${report.rejected} 个未通过；新增 ${report.added} 个资源`;
            saved.textContent = report.added ? `✓ 「${songTitle}」/ ${performer} 新增 ${report.added} 个符合规则的资源；未通过筛选的候选没有录入。` : report.entries.length ? '通过筛选的资源均已存在，没有新增。' : '没有候选通过筛选，未录入任何资源。';
            saved.hidden = false;
        }
        catch (error) {
            searchStatus.textContent = `搜索失败：${error.message}${location.protocol === 'file:' ? '（请确认本机搜索服务已启动）' : ''}`;
        }
        finally {
            searchButton.disabled = false;
        }
    };
    searchButton.onclick = searchAll;
    [titleInput, performerInput].forEach(input => input.onkeydown = event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            searchAll();
        }
    });
    const fileInput = document.getElementById('batchCsvFile'), dropzone = fileInput?.closest('.csv-file-button'), preview = document.getElementById('batchCsvPreview'), importButton = document.getElementById('batchCsvImport'), batchStatus = document.getElementById('batchSongStatus');
    if (!fileInput || !dropzone || !preview || !importButton)
        return;
    let records = [];
    const loadFile = file => {
        if (!file)
            return;
        const reader = new FileReader();
        reader.onload = () => { records = window.parseSongCsv(String(reader.result || '')); preview.innerHTML = records.length ? `<strong>已读取 ${records.length} 首歌曲</strong>${records.slice(0, 8).map(row => `<span>${esc(row.title)} · ${esc(row.performer)}</span>`).join('')}${records.length > 8 ? `<small>另有 ${records.length - 8} 首…</small>` : ''}` : '没有读取到有效数据，请使用 CSV 模板（歌名必填，其他列可留空）'; importButton.disabled = !records.length; };
        reader.onerror = () => { preview.textContent = 'CSV 文件读取失败'; records = []; importButton.disabled = true; };
        reader.readAsText(file, 'utf-8');
    };
    fileInput.onchange = () => loadFile(fileInput.files?.[0]);
    dropzone.ondragover = event => { event.preventDefault(); dropzone.classList.add('drag-over'); };
    dropzone.ondragleave = () => dropzone.classList.remove('drag-over');
    dropzone.ondrop = event => {
        event.preventDefault();
        dropzone.classList.remove('drag-over');
        const file = [...event.dataTransfer.files].find(item => item.name.toLowerCase().endsWith('.csv') || item.type === 'text/csv');
        if (file)
            loadFile(file);
        else
            preview.textContent = '请拖入 CSV 文件';
    };
    importButton.onclick = async () => {
        if (!records.length)
            return;
        importButton.disabled = true;
        saved.hidden = true;
        let addedSongs = 0, addedResources = 0, processedResults = 0;
        const failures = [];
        for (let index = 0; index < records.length; index++) {
            const record = records[index];
            batchStatus.textContent = `正在处理 ${index + 1} / ${records.length}：${record.title}`;
            try {
                const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(record.title)}&spec=5`), data = await readBilibiliSearchResponse(response);
                if (!response.ok || !data.success)
                    throw new Error(data.message || '搜索失败');
                const items = data.items || [];
                if (!items.length) {
                    failures.push(`${record.title}（无候选）`);
                    continue;
                }
                let songAdded = 0;
                for (const item of items) {
                    processedResults++;
                    songAdded += autoImportBilibili(record.title, item, null, record.performer).added.length;
                }
                if (songAdded) {
                    addedSongs++;
                    addedResources += songAdded;
                }
            }
            catch (error) {
                failures.push(`${record.title}（${error.message}）`);
            }
        }
        batchStatus.textContent = `处理完成：搜索结果 ${processedResults} 项，新增 ${addedSongs} 首歌曲、${addedResources} 个资源${failures.length ? `，${failures.length} 首未录入` : ''}`;
        saved.textContent = failures.length ? `未录入：${failures.join('、')}。仅录入通过筛选且尚未收录的资源。` : '✓ 批量处理完成：仅录入通过筛选且尚未收录的资源。请前往“编辑”检查新增内容。';
        saved.hidden = false;
        importButton.disabled = false;
    };
}

function bindSplitSearchImport() {
    const titleInput = document.getElementById('aTitle'), performerInput = document.getElementById('aPerformer'), searchButton = document.getElementById('bilibiliSearchButton'), searchStatus = document.getElementById('bilibiliSearchStatus'), searchResults = document.getElementById('bilibiliSearchResults'), saved = document.getElementById('adminSaved');
    if (!titleInput || !performerInput || !searchButton)
        return;
    searchButton.textContent = '搜索';
    let importButton = document.getElementById('bilibiliImportAllButton');
    if (!importButton) {
        importButton = document.createElement('button');
        importButton.type = 'button';
        importButton.id = 'bilibiliImportAllButton';
        importButton.className = 'batch-search-button secondary-import-button';
        importButton.textContent = '录入全部';
        importButton.disabled = true;
        searchButton.insertAdjacentElement('afterend', importButton);
    }
    let items = [], searchedTitle = '', searchedPerformer = '';
    const invalidate = () => { items = []; searchedTitle = ''; searchedPerformer = ''; importButton.disabled = true; };
    const searchOnly = async () => {
        const songTitle = titleInput.value.trim(), performer = performerInput.value.trim();
        if (!songTitle || !performer) {
            searchStatus.textContent = '歌曲名称和歌手均为必填项';
            (!songTitle ? titleInput : performerInput).focus();
            return;
        }
        searchButton.disabled = true;
        importButton.disabled = true;
        saved.hidden = true;
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        searchStatus.textContent = '正在搜索 Bilibili…';
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(songTitle)}&spec=5`), data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success)
                throw new Error(data.message || '搜索失败');
            const allItems = (data.items || []).map(item=>({...item,performerNames:[performer]}));
            items = allItems.filter(item => window.NicokaraNewResources.prepareNewResourceParts(songTitle, item).length);
            searchedTitle = songTitle;
            searchedPerformer = performer;
            searchResults.innerHTML = items.map(item => `<article class="bilibili-search-item simple-import-result"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知UP主')} · ${esc(item.duration || '未知时长')}</small></div><span class="pending-import-state">待录入</span></article>`).join('');
            searchResults.hidden = !items.length;
            searchStatus.textContent = items.length ? `找到 ${items.length} 个结果，确认后点击“录入全部”` : '没有找到符合录入规范的结果';
            importButton.disabled = !items.length;
        }
        catch (error) {
            invalidate();
            searchStatus.textContent = `搜索失败：${error.message}${location.protocol === 'file:' ? '（请确认本机搜索服务已启动）' : ''}`;
        }
        finally {
            searchButton.disabled = false;
        }
    };
    const importAll = () => {
        if (!items.length || titleInput.value.trim() !== searchedTitle || performerInput.value.trim() !== searchedPerformer) {
            invalidate();
            searchStatus.textContent = '歌曲信息已改变，请重新搜索';
            return;
        }
        importButton.disabled = true;
        const report = importSearchCandidates(searchedTitle, items, searchedPerformer);
        searchResults.innerHTML = importCandidateMarkup(report.entries);
        searchStatus.textContent = `处理 ${report.entries.length} 个通过筛选的候选，新增 ${report.added} 个资源`;
        saved.textContent = report.added ? `✓ 「${searchedTitle}」新增 ${report.added} 个符合规则的资源。` : '通过筛选的资源均已存在，没有新增。';
        saved.hidden = false;
    };
    searchButton.onclick = searchOnly;
    importButton.onclick = importAll;
    [titleInput, performerInput].forEach(input => {
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                searchOnly();
            }
        };
        input.addEventListener('input', invalidate);
    });
}

function bilibiliId(url) { return url.match(/(?:video\/)?(BV[\w]+|av\d+)/i)?.[1] || ''; }

function bilibiliFallback(url) { const id = bilibiliId(url); return id ? `Bilibili · ${id}` : 'Bilibili Nicokara 资源'; }

function formatDuration(seconds) { const total = Math.max(0, Number(seconds) || 0), hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60), secs = Math.floor(total % 60); return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}` : `${minutes}:${String(secs).padStart(2, '0')}`; }

function bindDurationCapture() {
    const form = document.getElementById('unifiedForm'), input = document.getElementById('aDuration');
    if (!form || !input)
        return;
    form.addEventListener('submit', () => {
        const duration = input.value.trim();
        setTimeout(() => {
            const latest = videos[videos.length - 1];
            if (latest) {
                latest.duration = duration;
                persistLibrary();
            }
        }, 0);
    }, true);
}

async function parseBilibili(url) {
    const title = document.getElementById('aVideoTitle'), duration = document.getElementById('aDuration'), status = document.getElementById('parseStatus'), id = bilibiliId(url);
    if (!id) {
        status.textContent = '未识别到 Bilibili BV / AV 链接';
        return;
    }
    if (!title.value.trim())
        title.value = bilibiliFallback(url);
    status.textContent = '正在读取 Bilibili 标题与时长…';
    try {
        const key = id.toLowerCase().startsWith('bv') ? 'bvid' : 'aid';
        const value = key === 'aid' ? id.slice(2) : id;
        const response = await fetch(`https://api.bilibili.com/x/web-interface/view?${key}=${encodeURIComponent(value)}`);
        const json = await response.json();
        if (json.code === 0 && json.data?.title) {
            title.value = cleanBilibiliTitle(json.data.title) || title.value;
            if (duration && json.data.duration)
                duration.value = formatDuration(json.data.duration);
            status.textContent = '已自动读取标题与时长，可继续手动修改';
        }
        else
            status.textContent = '已保留分享文本中的标题，可手动修改';
    }
    catch {
        status.textContent = '已保留分享文本中的标题，可手动修改';
    }
}

function extractShareUrl(text) { return text.match(/https?:\/\/[^\s\u00a0]+/i)?.[0] || text.trim(); }

function cleanBilibiliTitle(raw) {
    let value = raw.replace(/https?:\/\/[^\s\u00a0]+[\s\S]*/i, '').trim();
    if (value.startsWith('【【') && value.endsWith('】】'))
        value = value.slice(1, -1);
    value = value.replace(/【(?:ニコカラ|カラオケ|Karaoke)】/gi, '').replace(/【[^】]*】/g, '').trim();
    value = value.replace(/^[【[\s]+|[】\]\s]+$/g, '').trim();
    return value;
}

function songNameFromTitle(raw) { const cleaned = cleanBilibiliTitle(raw); return cleaned.replace(/\s+[-–—]\s+[^-–—]+$/, '').trim() || cleaned; }

function parseSharedBilibili(text) {
    const url = extractShareUrl(text), rawTitle = text.slice(0, text.indexOf(url) >= 0 ? text.indexOf(url) : 0).trim(), urlInput = document.getElementById('aUrl'), trackTitle = document.getElementById('aTitle'), videoTitle = document.getElementById('aVideoTitle');
    urlInput.value = url;
    if (rawTitle) {
        const cleaned = cleanBilibiliTitle(rawTitle), song = songNameFromTitle(rawTitle);
        if (song)
            trackTitle.value = song;
        if (cleaned)
            videoTitle.value = cleaned;
    }
    parseBilibili(url);
}

function parseTable(text) {
    const delimiter = text.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            }
            else if (c === '"')
                quoted = false;
            else
                field += c;
        }
        else if (c === '"')
            quoted = true;
        else if (c === delimiter) {
            row.push(field);
            field = '';
        }
        else if (c === '\n') {
            row.push(field.replace(/\r$/, ''));
            rows.push(row);
            row = [];
            field = '';
        }
        else
            field += c;
    }
    if (field || row.length) {
        row.push(field);
        rows.push(row);
    }
    const clean = rows.filter(r => r.some(x => x.trim()));
    if (!clean.length)
        return [];
    const first = clean[0].map(x => x.trim().toLowerCase()), hasHeader = first.some(x => ['歌名', '歌曲名', 'title'].includes(x));
    const header = hasHeader ? first : ['歌名', '演唱者', '视频链接'];
    const body = hasHeader ? clean.slice(1) : clean;
    const find = (names) => names.map(n => header.indexOf(n)).find(i => i >= 0);
    const ti = find(['歌名', '歌曲名', 'title']), pi = find(['演唱者', '歌手', 'performer', 'band_name']), ui = find(['视频链接', '链接', 'url']);
    return body.map(r => ({ title: (r[ti] || '').trim(), performer: (r[pi] || '').trim(), url: extractShareUrl((r[ui] || '').trim()) })).filter(x => x.title && /^https?:\/\//.test(x.url));
}

function importBatch(records) {
    let addedTracks = 0, addedVideos = 0;
    for (const record of records) {
        let track = null;
        if (!track) {
            track = { id: `track-batch-${Date.now()}-${addedTracks}`, title: record.title, aliases: [], note: '', tagIds: [] };
            window.NicokaraImportReview.append(importReviewData(),track);
            addedTracks++;
        }
        const names = parseNewPerformers(record.performer), performerTags = names.length ? names.map(name => {
            let found = tags.find(t => t.scope === 'songVersion' && norm(t.name) === norm(name));
            if (!found) {
                found = { id: `performer-batch-${Date.now()}-${tags.length}`, name, scope: 'songVersion' };
                tags.push(found);
            }
            return found;
        }) : newPerformerTags([]);
        let version = versions.find(v => v.trackId === track.id && norm(v.displayName) === norm(record.performer));
        if (!version) {
            version = { id: `version-batch-${Date.now()}-${versions.length}`, trackId: track.id, displayName: names.join('、'), tagIds: performerTags.map(x => x.id), note: '' };
            versions.push(version);
        }
        if (!videos.some(v => v.songVersionId === version.id && v.url === record.url)) {
            if (!tags.some(tag => tag.id === 'pending-review')) tags.push({id:'pending-review',name:'待审核',scope:'video'});
            videos.push({ id: `video-batch-${Date.now()}-${videos.length}`, songVersionId: version.id, title: bilibiliFallback(record.url), url: record.url, platform: 'Bilibili', reviewEligible: true, tagIds: ['pending-review'], note: '', priority: 0, available: true });
            addedVideos++;
        }
    }
    rebuildIndexes();
    persistLibrary();
    return { addedTracks, addedVideos };
}

function bindBatch() {
    const file = document.getElementById('batchFile'), text = document.getElementById('batchText'), button = document.getElementById('batchImport'), status = document.getElementById('batchStatus');
    if (!file || !text || !button)
        return;
    file.onchange = () => {
        const selected = file.files?.[0];
        if (!selected)
            return;
        const reader = new FileReader();
        reader.onload = () => { text.value = String(reader.result || ''); const count = parseTable(text.value).length; status.textContent = `已读取 ${count} 条有效记录，点击批量导入`; };
        reader.readAsText(selected, 'utf-8');
    };
    button.onclick = () => {
        const records = parseTable(text.value);
        if (!records.length) {
            status.textContent = '没有找到有效记录，请检查三列必填数据';
            return;
        }
        const result = importBatch(records);
        status.textContent = `导入完成：新增 ${result.addedTracks} 首歌曲、${result.addedVideos} 个视频`;
        text.value = '';
        if(tracks.some(t=>t.importReview?.status==='pending'))showImportReviews();
    };
}
