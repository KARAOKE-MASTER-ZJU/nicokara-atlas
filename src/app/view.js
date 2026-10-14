function resourceUnavailable(video) {
    return !video || video.available === false || video.resourceCheck?.status === 'unavailable' || (video.tagIds || []).includes('resource-unavailable');
}
function selectPreferredResource(resources) {
    const usable = resources.filter(video => !resourceUnavailable(video));
    return usable.find(video => (video.tagIds || []).includes('on')) || usable[0];
}
// Browser application: view. See src/app/README.md.
function searchTerms(value) {
    return String(value || '').normalize('NFKC').trim().split(/\s+/u).map(norm).filter(Boolean);
}
function matchesSearchFields(values, terms) {
    const fields = values.map(value => norm(String(value || '')));
    return terms.every(term => fields.some(field => field.includes(term)));
}
function sortSongSearchResults(items, value, titleOf) {
    const terms = searchTerms(value);
    const unclassified=item=>{const track=item.track||item;return track.id==='unclassified-resources'||track.title==='未归类';};
    if (!terms.length) return [...items.filter(item=>!unclassified(item)),...items.filter(unclassified)];
    const phrase = terms.join('');
    const rank = title => {
        const text = norm(String(title || ''));
        const position = text.indexOf(phrase);
        const positions = terms.map(term => text.indexOf(term));
        if(positions.some(position=>position<0))return [4,0,0,text.length];
        const start = Math.min(...positions), end = Math.max(...positions.map((p, i) => p + terms[i].length));
        return [text === phrase ? 0 : text.startsWith(phrase) ? 1 : position >= 0 ? 2 : 3,
            position >= 0 ? position : end - start, start, text.length];
    };
    return items.map((item, index) => ({item, index, rank: rank(titleOf(item))})).sort((a, b) => {
        const last=Number(unclassified(a.item))-Number(unclassified(b.item));if(last)return last;
        for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i];
        return a.index - b.index;
    }).map(entry => entry.item);
}
function filter(extra) {
    const cacheKey = JSON.stringify([query, [...(extra || selected)].sort()]);
    if (filterResultCache.has(cacheKey)) return filterResultCache.get(cacheKey);
    const chosen = extra || selected, scopes = scope => chosen.filter(id => tag(id)?.scope === scope), tt = scopes('track'), sv = scopes('songVersion'), vt = scopes('video'), ct = scopes('custom'), terms = searchTerms(query);
    const results = tracks.flatMap(track => { if (!tt.every(id => track.tagIds.includes(id)))
        return []; const vs = (versionsByTrack.get(track.id) || []).filter(version => sv.every(id => version.tagIds.includes(id))).flatMap(version => { const all = videosByVersion.get(version.id) || [], customIds = ct.length ? new Set([...(track.tagIds || []), ...(version.tagIds || []), ...all.flatMap(video => video.tagIds || [])]) : null; if (!ct.every(id => customIds.has(id)))
        return []; const matched = vt.length ? all.filter(video => vt.every(id => video.tagIds.includes(id))) : all; if (vt.length && !matched.length)
        return []; const searchable = (vt.length || ct.length) ? matched.filter(video => {
            const ids = new Set([...track.tagIds, ...version.tagIds, ...(video.tagIds || [])]);
            return ct.every(id => ids.has(id));
        }) : matched;
        const commonIds = new Set([...track.tagIds, ...version.tagIds]);
        if ((vt.length || ct.length) && !searchable.length && (vt.length || matched.length || !ct.every(id => commonIds.has(id)))) return [];
        const songMatches=matchesSearchFields([track.title],terms);
        const found=songMatches?searchable:searchable.filter(video=>matchesSearchFields([track.title,video.title],terms));
        if(!songMatches&&!found.length)return [];
        return [{ version, videos: found }]; }); return vs.length ? [{ track, versions: vs }] : []; });
    if (filterResultCache.size >= 16) filterResultCache.clear();
    const sorted = sortSongSearchResults(results, query, result => result.track.title);
    filterResultCache.set(cacheKey, sorted); return sorted;
}

const contextualTagCounts = new WeakMap();
function count(id) {
    if (!selected.length && !query.trim() && page !== 'favorites') return tagTrackCounts.get(id) || 0;
    let counts = contextualTagCounts.get(countCache);
    if (!counts) {
        counts = {songs:new Map(),resources:new Map()};
        const favoriteIds = page === 'favorites' ? new Set(favorites) : null;
        for (const {track, versions} of filter()) {
            const ids = new Set();
            const add = (labels, scope) => {
                for (const label of labels || []) {
                    const definition = tagsById.get(label);
                    if (definition?.scope === scope || definition?.scope === 'custom') ids.add(label);
                }
            };
            for (const {version, videos} of versions) {
                const allFavorite = !favoriteIds || favoriteIds.has(track.id) || favoriteIds.has(version.id);
                const visible = allFavorite ? videos : videos.filter(video => favoriteIds.has(video.id));
                if (!allFavorite && !visible.length) continue;
                add(track.tagIds, 'track');
                add(version.tagIds, 'songVersion');
                for (const video of visible) {
                    add(video.tagIds, 'video');
                    if(resourceUnavailable(video))continue;
                    const resourceIds=new Set();
                    for(const [labels,scope] of [[track.tagIds,'track'],[version.tagIds,'songVersion'],[video.tagIds,'video']]){
                        for(const label of labels||[]){const definition=tagsById.get(label);if(definition?.scope===scope||definition?.scope==='custom')resourceIds.add(label);}
                    }
                    for(const label of resourceIds)counts.resources.set(label,(counts.resources.get(label)||0)+1);
                }
            }
            for (const label of ids) counts.songs.set(label, (counts.songs.get(label) || 0) + 1);
        }
        contextualTagCounts.set(countCache, counts);
    }
    return counts.songs.get(id) || 0;
}

function resourceCount(id) {
    if(!selected.length&&!query.trim()&&page!=='favorites')return tagResourceCounts.get(id)||0;
    count(id);
    return contextualTagCounts.get(countCache)?.resources.get(id)||0;
}

const chip = (id, remove = false) => {
 const item=tag(id),button=`<button class="tag ${selected.includes(id)?'selected':''}" data-tag="${esc(id)}" title="${esc(item.name)}" ${editMode?`draggable="true" data-drag-tag="${esc(id)}"`:''}><span>${esc(item.name)}</span>${remove?'<span>×</span>':`<small title="歌曲数量 / 可用资源数量">${count(id)} / ${resourceCount(id)}</small>`}</button>`;
 return editMode&&!remove?`<div class="editable-tag-row">${button}<button type="button" class="tag-edit-button" data-edit-tag="${esc(id)}" aria-label="编辑标签：${esc(item.name)}" title="编辑标签">✎</button></div>`:button;
};
const sidebarTagGroups={song:['企划','系列与组合','歌手/乐队','声优','收录状态','歌曲自定义'],resource:['UP主','人声','视频类型','审核状态','个性化标签'],shared:['自定义标签']};
function defaultTagPlacement(item){
 if(item.id.startsWith('uploader-'))return {scope:'resource',group:'UP主'};
 if(['on','off','vocal-unmarked'].includes(item.id))return {scope:'resource',group:'人声'};
 if(item.id==='live')return {scope:'resource',group:'视频类型'};
 if(item.id==='pending-review')return {scope:'resource',group:'审核状态'};
 if(item.id.startsWith('performer-'))return {scope:'song',group:'歌手/乐队'};
 if(['unrecorded','new-recorded-song','pending-resource-search'].includes(item.id))return {scope:'song',group:'收录状态'};
 if(item.scope==='track'&&(item.category==='企划'||item.id.startsWith('metadata-project:')))return {scope:'song',group:'企划'};
 if(item.scope==='track'&&['系列与组合','シリーズ'].includes(item.category))return {scope:'song',group:'系列与组合'};
 if(item.id.startsWith('custom-')&&!item.sidebarScope)return {scope:'shared',group:'自定义标签'};
 if(['track','songVersion'].includes(item.scope))return {scope:'song',group:item.category||'歌曲自定义'};
 if(item.scope==='video')return {scope:'resource',group:item.category||'个性化标签'};
 return {scope:'shared',group:item.category||'自定义标签'};
}
function deletedSidebarGroups(scope){return tags.find(t=>t.id==='settings-sidebar-groups')?.deletedGroups?.[scope]||[];}
function availableSidebarGroups(scope){return sidebarTagGroups[scope].filter(group=>!deletedSidebarGroups(scope).includes(group));}
function tagPlacement(item){const fallback=defaultTagPlacement(item),scope=Object.hasOwn(sidebarTagGroups,item.sidebarScope)?item.sidebarScope:fallback.scope;const group=item.sidebarGroup||fallback.group;return {scope,group:deletedSidebarGroups(scope).includes(group)?'其他标签':group};}
function compareSidebarTags(a,b){return count(b.id)-count(a.id)||a.name.localeCompare(b.name);}

const tagGroupPages=new Map();
let collapsedTagScopes=new Set();
try { const saved=JSON.parse(localStorage.getItem('nicokara-collapsed-tag-scopes')||'[]'); if(Array.isArray(saved))collapsedTagScopes=new Set(saved.filter(x=>['song','resource','shared'].includes(x))); } catch {}
function bindTagScopeToggles() {
 document.querySelectorAll('details[data-tag-scope]').forEach(group=>group.addEventListener('toggle',()=>{
  if(!group.isConnected||searchTerms(tagQuery).length)return;
  const scope=group.dataset.tagScope;
  group.open?collapsedTagScopes.delete(scope):collapsedTagScopes.add(scope);
  try{localStorage.setItem('nicokara-collapsed-tag-scopes',JSON.stringify([...collapsedTagScopes]));}catch{}
 }));
}
function revealTagGroup(name,panelSelector,windowPosition) {
 const panel=document.querySelector(panelSelector);
 const group=panel&&[...panel.querySelectorAll('[data-label-group]')].find(el=>el.dataset.labelGroup===name);
 if(!group)return;
 const overflow=getComputedStyle(panel).overflowY;
 if(/auto|scroll/.test(overflow)&&panel.scrollHeight>panel.clientHeight){
  window.scrollTo({top:windowPosition,behavior:'instant'});
  panel.scrollTop=group.getBoundingClientRect().top-panel.getBoundingClientRect().top+panel.scrollTop-panel.clientTop;
 }else{
  const header=document.querySelector('.topbar');
  const offset=header?header.getBoundingClientRect().bottom:0;
  window.scrollTo({top:Math.max(0,window.scrollY+group.getBoundingClientRect().top-offset-12),behavior:'instant'});
 }
}
function tagPageControls(name,current,pages,attribute) {
 return pages>1?`<div class="tag-pagination"><button type="button" ${attribute}="${esc(name)}" data-target-page="${current-1}" ${current===1?'disabled':''} aria-label="${esc(name)}上一页"><span class="pagination-full">上一页</span><span class="pagination-short" aria-hidden="true">上页</span></button><span>${current} / ${pages}</span><button type="button" ${attribute}="${esc(name)}" data-target-page="${current+1}" ${current===pages?'disabled':''} aria-label="${esc(name)}下一页"><span class="pagination-full">下一页</span><span class="pagination-short" aria-hidden="true">下页</span></button></div>`:'';
}
function tagGroups(){ensureVocalTagDefinitions();ensureUploaderTagDefinitions();
 const terms=searchTerms(tagQuery);
 const group=(scope,title)=>{
  const list=tags.filter(t=>t.id!=='settings-sidebar-groups'&&!t.mergedInto).filter(t=>{const place=tagPlacement(t);return place.scope===scope&&place.group===title;}).filter(t=>editMode||selected.includes(t.id)||count(t.id)>0).filter(t=>matchesSearchFields([t.name,...(t.aliases||[])],terms)).sort(compareSidebarTags);
  if(!list.length&&!editMode)return '';
  const pages=Math.max(1,Math.ceil(list.length/10)),current=Math.max(1,Math.min(tagGroupPages.get(scope+':'+title)||1,pages));tagGroupPages.set(scope+':'+title,current);
  return `<section data-label-group="${esc(scope+':'+title)}" data-sidebar-scope="${scope}" data-sidebar-group="${esc(title)}"><h3>${esc(title)}<span>${list.length}${editMode?`<button type="button" class="delete-tag-group" data-delete-tag-group="${esc(title)}" data-delete-group-scope="${scope}" aria-label="删除分组：${esc(title)}" title="删除分组">×</button>`:''}</span></h3><div>${list.slice((current-1)*10,current*10).map(t=>chip(t.id)).join('')||'<small class="tag-drop-empty">拖动标签到这里</small>'}</div>${tagPageControls(scope+':'+title,current,pages,'data-tag-group-page')}</section>`;
 };
 return Object.entries(sidebarTagGroups).map(([scope,defaults])=>{
  const names=[...new Set([...availableSidebarGroups(scope),...tags.filter(t=>t.id!=='settings-sidebar-groups'&&tagPlacement(t).scope===scope).map(t=>tagPlacement(t).group)])],content=names.filter(title=>!deletedSidebarGroups(scope).includes(title)).map(title=>group(scope,title)).join('');
  return content?`<details class="tag-scope-group" data-tag-scope="${scope}" ${editMode||terms.length||!collapsedTagScopes.has(scope)?'open':''}><summary class="tag-scope-heading"><h2>${{song:'歌曲标签',resource:'资源标签',shared:'通用标签'}[scope]}</h2><span class="tag-scope-chevron" aria-hidden="true"></span></summary><div class="tag-scope-content">${content}</div></details>`:'';
 }).join('');
}

let countContext = '';
function refreshResourceCards(ids) {
    const focusedResource = document.activeElement?.getAttribute('data-toggle-resources');
    if (editMode || batchMode || page !== 'library') { render(); return; }
    const results = filter();
    for (const id of ids) {
        const button = [...root.querySelectorAll('[data-toggle-resources]')].find(item => item.dataset.toggleResources === id);
        const result = results.find(item => item.track.id === id);
        if (button && result) button.closest('.track-card').outerHTML = card(result);
    }
    const expandAll = root.querySelector('[data-expand-all]');
    if (expandAll) expandAll.textContent = [...root.querySelectorAll('[data-toggle-resources]')].every(button => expandedVideos.includes(button.dataset.toggleResources)) ? '收起本页全部资源' : '展开本页全部资源';
    root.querySelectorAll('[data-copy-resource]').forEach(button => button.onclick = () => copyPlainLink(button.dataset.copyResource));
    root.querySelectorAll('[data-fav]').forEach(button => button.onclick = event => { event.stopPropagation(); void toggleFav(button.dataset.fav, button); });
    root.querySelectorAll('[data-copy-video]').forEach(button => button.onclick = event => { event.preventDefault(); copyVideoLink(button.dataset.copyTitle, button.dataset.copyVideo); });
    bindPaging();
    bindCardClickSelection();
    if (focusedResource) [...root.querySelectorAll('[data-toggle-resources]')].find(button => button.dataset.toggleResources === focusedResource)?.focus({preventScroll:true});
}
function render() {
    if(!currentUser && ["favorites","admin","resource-search"].includes(page))page="library";
    clearLibraryViewUpdate();
    recordEditUndo();
    document.title = 'NICOKARA ATLAS';
    if (editMode) rebuildIndexes();
    document.body.classList.toggle('edit-mode', editMode);
    const nextCountContext = JSON.stringify([libraryRevision, query, [...selected].sort(), page, page === 'favorites' ? favorites : []]);
    if (countContext !== nextCountContext) { countCache = {}; countContext = nextCountContext; }
    let results = filter();
    if (page === 'favorites') {
        const favoriteIds = new Set(favorites);
        results = results.map(r => ({ ...r, versions: r.versions.flatMap(v => {
            if (favoriteIds.has(r.track.id) || favoriteIds.has(v.version.id)) return [v];
            const matched = v.videos.filter(video => favoriteIds.has(video.id));
            return matched.length ? [{...v,videos:matched}] : [];
        }) })).filter(r => r.versions.length);
    }
    if (showNewOnly)
        results = results.filter(result => result.versions.some(version => version.videos.some(video => (video.tagIds || []).includes('pending-review'))));
    if (showUnrecordedOnly)
        results = results.filter(result => !(versionsByTrack.get(result.track.id) || []).some(version => (videosByVersion.get(version.id) || []).length));
    const total = results.reduce((n, r) => n + r.versions.reduce((sum, v) => sum + v.videos.filter(video=>!resourceUnavailable(video)).length, 0), 0), songPages = Math.max(1, Math.ceil(results.length / pageSize));
    if (songPage > songPages)
        songPage = songPages;
    const pagedResults = results.slice((songPage - 1) * pageSize, songPage * pageSize);
    const navigationDisabled = researching ? ' disabled aria-disabled="true" title="请等待当前操作完成"' : '';
    root.innerHTML = `<div class="app"><header class="topbar"><button class="brand" data-page="library"${navigationDisabled}><strong>NICOKARA</strong></button><nav aria-label="主要导航"><button class="${page === 'library' && !editMode ? 'active' : ''}" data-page="library"${navigationDisabled}>曲库</button><button class="${page === 'favorites' ? 'active' : ''}" data-page="favorites"${navigationDisabled}>收藏</button><button class="${page === 'resource-search' || page === 'admin' ? 'active' : ''}" data-admin-page${navigationDisabled}>任务</button><button class="${editMode ? 'active edit-mode-active' : ''}" data-edit-mode${navigationDisabled}>${editMode ? '退出编辑' : '编辑'}</button><button data-backup${navigationDisabled}>备份</button>${AtlasKtv.controls()}<button class="account-button" data-account${navigationDisabled}>${currentUser ? esc(currentUser) : '登录'}</button>${editMode ? '<button type="button" class="cancel-edit-button" data-undo-edit title="撤回上一步编辑操作">撤回上一步</button><button class="cancel-edit-button" data-cancel-edit>取消</button><button class="save-edit-button" data-save-edit>保存</button>' : ''}</nav></header>${AtlasKtv.status()}
  ${page === 'resource-search' || page === 'admin' ? resourceSearchPage() : `<main class="main-grid${filterPanelCollapsed ? ' filters-collapsed' : ''}"><div class="filter-sidebar"><button type="button" class="filter-toggle" data-filter-toggle aria-expanded="${!filterPanelCollapsed}" aria-controls="filter-panel">${filterPanelCollapsed ? '展开筛选' : '收起筛选'}${selected.length ? `（已选 ${selected.length}）` : ''}</button><aside id="filter-panel" class="filter-panel" ${filterPanelCollapsed ? 'hidden' : ''}><div class="panel-title"><span>筛选</span><button id="clear">清空</button></div>${selected.length ? `<div class="selected-box"><div>${selected.map(x => chip(x, true)).join('')}</div></div>` : ''}<div class="tag-search"><input id="tagQuery" aria-label="搜索标签" autocomplete="off" value="${esc(tagQuery)}" placeholder="搜索标签"></div><div class="tag-groups">${tagGroups()}</div></aside></div><section class="content"><div class="search-box"><input id="search" autocomplete="off" value="${esc(query)}" placeholder="搜索歌曲或资源…" aria-label="搜索歌曲或资源"></div><div class="results-toolbar"><div>${results.length} 首歌曲 · ${total} 个视频</div><div class="library-view-tools"><button type="button" data-expand-all>${pagedResults.length && pagedResults.every(result => expandedVideos.includes(result.track.id)) ? '收起本页全部资源' : '展开本页全部资源'}</button><label>每页 <select data-page-size><option value="20" ${pageSize === 20 ? 'selected' : ''}>20</option><option value="50" ${pageSize === 50 ? 'selected' : ''}>50</option><option value="100" ${pageSize === 100 ? 'selected' : ''}>100</option><option value="500" ${pageSize === 500 ? 'selected' : ''}>500</option><option value="1000" ${pageSize === 1000 ? 'selected' : ''}>1000</option></select> 项</label></div></div><div class="results-list">${results.length ? pagedResults.map(r => card(r)).join('') : `<div class="empty"><h3>无结果</h3><p>请调整搜索或筛选条件</p></div>`}</div>${results.length > pageSize ? `<div class="song-pagination"><button data-song-page="${songPage - 1}" ${songPage === 1 ? 'disabled' : ''}>上一页</button><span>${songPage} / ${songPages}</span><button data-song-page="${songPage + 1}" ${songPage === songPages ? 'disabled' : ''}>下一页</button></div>` : ''}</section></main>`}</div>`;
    setupBackupButton();
    updateSyncStatus();
    root.querySelectorAll('[data-save-edit], [data-cancel-edit]').forEach(button => { button.disabled = researching; });
    const brandText = root.querySelector('.brand strong');
    if (brandText)
        brandText.textContent = 'NICOKARA ATLAS';
    if (editMode && page !== 'admin') {
        const panel = document.querySelector('.filter-panel'), guide = document.createElement('div');
        guide.className = 'edit-guide';
        guide.innerHTML = '<strong>编辑模式</strong><p>拖动标签到分组或其他标签前调整位置；点击 ✎ 修改标签。也可拖到歌曲或视频添加标签，完成后点击右上角“保存”。</p><div class="custom-tag-creator"><input data-new-custom-tag placeholder="新标签名称"><button type="button" data-create-custom-tag>创建标签</button></div>';
        panel?.querySelector('.panel-title')?.after(guide);
    }
    const pageBrand = root.querySelector('.brand strong');
    if (pageBrand)
        pageBrand.textContent = 'NICOKARA ATLAS';
    setupLibraryTools(results, pagedResults);
    displayResourceSearchProgress();
    displayVocalProgress();
    displayResourceChecks();
    bind();
    bindTagScopeToggles();
    bindResourceSearch();
    bindNewMarkers();
    bindEditEnhancements();
    bindPaging();
    bindEditModeDnD();
    bindDurationCapture();
    bindRevueSearch();
    if (page === 'admin')
        bindSongEntry();
    bindImportReviews();
}

function singerDisplay(songVersions) {
 const names=[...new Set(songVersions.flatMap(version=>{
  const creditNames=(version.tagIds||[]).filter(id=>id.startsWith('performer-')).map(id=>tag(id)?.name).filter(Boolean);
  const display=version.displayName||'';
  if(creditNames.length&&['、',' × ',' · '].some(separator=>creditNames.join(separator)===display))return creditNames;
  return display.split('、').map(name=>name.trim()).filter(Boolean);
 }))];
 return {full:names.join('、'),short:names.slice(0,3).join('、')+(names.length>3?'等':'')};
}
function relatedTagIds(track) { const vs = versionsByTrack.get(track.id) || []; return [...new Set([...(track.tagIds || []), ...vs.flatMap(v => v.tagIds)])].filter(id => !id.startsWith('performer-') && !id.startsWith('uploader-') && ['track', 'songVersion', 'custom'].includes(tag(id)?.scope)); }

function editor(track) { const current = relatedTagIds(track), options = tags.filter(t => !t.id.startsWith('performer-') && !t.id.startsWith('uploader-')).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join(''); return `<div class="quick-editor"><div class="quick-editor-head"><strong>编辑歌曲</strong><button type="button" data-edit-close>关闭</button></div><div class="current-tags">${current.length ? current.map(id => `<span class="mini-tag">${esc(tag(id).name)}</span>`).join('') : '暂无标签'}</div><div class="edit-row"><label>添加现有标签<select id="editAdd-${esc(track.id)}"><option value="">请选择</option>${options}</select></label><button type="button" data-edit-add="${esc(track.id)}">添加</button></div><div class="edit-row"><label>新标签<input id="editNew-${esc(track.id)}" placeholder="自由输入标签名称"></label><label>类型<select id="editScope-${esc(track.id)}"><option value="video">视频资源</option><option value="track">歌曲</option></select></label><button type="button" data-edit-new="${esc(track.id)}">创建并添加</button></div><div class="edit-row"><label>替换<select id="editOld-${esc(track.id)}"><option value="">原标签</option>${current.map(id => `<option value="${esc(id)}">${esc(tag(id).name)}</option>`).join('')}</select></label><label>为<select id="editReplace-${esc(track.id)}"><option value="">新标签</option>${options}</select></label><button type="button" data-edit-replace="${esc(track.id)}">替换</button></div><button type="button" class="danger-button" data-edit-delete="${esc(track.id)}">删除歌曲及全部视频</button></div>`; }

function videoRow(v) {
    const meta = [String(v.platform || '').toLowerCase() === 'bilibili' ? '' : v.platform, v.duration, v.uploader ? 'UP主：' + v.uploader : '', resourceUnavailable(v)&&(v.resourceCheck?.unavailableAt||v.resourceCheck?.checkedAt)?'失效检测：'+new Date(v.resourceCheck.unavailableAt||v.resourceCheck.checkedAt).toLocaleString('zh-CN'):''].filter(Boolean).map(esc).join(' · ');
    const sortedTagIds = [...new Set(v.tagIds)].filter(id => tag(id)&&(!resourceUnavailable(v)||!['on','off','vocal-unmarked','vocal-pending-confirmation'].includes(id))).sort((a,b) => Number(['on','off'].includes(a)) - Number(['on','off'].includes(b)) || tag(a).name.localeCompare(tag(b).name,'en',{sensitivity:'base'}));
    const filterTag = id => '<span class="mini-tag dark">'+esc(tag(id).name)+'</span>';
    const unavailable=resourceUnavailable(v);
    const failedAt=v.resourceCheck?.unavailableAt||v.resourceCheck?.checkedAt;
    const statusLabel=unavailable?'<span class="video-resource-status"><span class="mini-tag dark"'+(failedAt?' title="失效检测时间：'+esc(new Date(failedAt).toLocaleString('zh-CN'))+'"':'')+'>资源不可用</span></span>':'';
    const labels = editMode
        ? sortedTagIds.filter(id=>!id.startsWith('uploader-')&&id!=='resource-unavailable').map(id=>'<span class="mini-tag dark">'+esc(tag(id).name)+'<button type="button" data-remove-video-tag="'+esc(id)+'" data-video-id="'+esc(v.id)+'" aria-label="删除标签">×</button></span>').join('') || '<small>拖动标签到此视频</small>'
        : sortedTagIds.filter(id=>['audit-pending-delete','audit-pending-recheck'].includes(id)).map(filterTag).join('')+'<span class="video-vocal-tags">'+sortedTagIds.filter(id=>['on','off','vocal-pending-confirmation'].includes(id)).map(id=>'<span class="mini-tag dark">'+esc(tag(id).name)+'</span>').join('')+'</span>';
    return '<div class="video-row'+(editMode?' video-edit-row':'')+(resourceUnavailable(v)?' resource-unavailable':'')+'" data-resource-id="'+esc(v.id)+'"'+(editMode?' data-drop-video="'+esc(v.id)+'"':'')+'><div class="video-info"><a '+(resourceUnavailable(v)?'aria-disabled="true" data-resource-disabled="true" title="资源不可用"':'href="'+esc(v.url)+'" target="_blank" rel="noreferrer"')+' class="video-edit-link"><strong>'+esc(v.title)+'</strong></a><div class="video-meta">'+(meta?'<span class="resource-meta-text">'+meta+'</span>':'')+'<span class="video-tags'+(editMode?' edit-video-tags':'')+'">'+labels+statusLabel+'</span></div></div>'+(editMode?'<button type="button" class="video-delete" data-delete-video="'+esc(v.id)+'" title="删除视频" aria-label="删除视频">×</button>':AtlasKtv.button(v))+'</div>';
}

function bindPaging() { const pagination = document.querySelector('.song-pagination'); if (pagination && !pagination.querySelector('.page-jump')) {
    const totalPages = Math.max(1, Math.ceil(filter().length / pageSize)), jump = document.createElement('form');
    jump.className = 'page-jump';
    jump.innerHTML = `<label>跳至 <input type="number" min="1" max="${totalPages}" value="${songPage}" aria-label="页码"> 页</label><button type="submit">跳转</button>`;
    jump.onsubmit = event => { event.preventDefault(); const input = jump.querySelector('input'), target = Math.min(totalPages, Math.max(1, Number(input.value) || 1)); songPage = target; window.scrollTo({ top: 0, behavior: 'smooth' }); render(); };
    pagination.appendChild(jump);
} document.querySelectorAll('[data-song-page]').forEach(button => button.onclick = () => { if (button.disabled)
    return; songPage = Number(button.dataset.songPage); window.scrollTo({ top: 0, behavior: 'smooth' }); render(); }); document.querySelectorAll('[data-toggle-resources]').forEach(button => button.onclick = () => { const id = button.dataset.toggleResources; expandedVideos = expandedVideos.includes(id) ? expandedVideos.filter(x => x !== id) : [...expandedVideos, id]; refreshResourceCards([id]); }); }

function selectedDisplayTagIds(ids) { return [...new Set(ids)].filter(id => ['on','off'].includes(id) && tag(id)); }
function selectedSongTags(track, vs) { const ids=[...new Set([...selectedDisplayTagIds([...(track.tagIds||[]), ...vs.flatMap(({version})=>version.tagIds||[])]), ...(track.tagIds||[]).filter(id=>id==='audit-exact-same-title'&&tag(id))])]; return ids.length ? '<div class="song-selected-tags">'+ids.map(id=>'<span class="mini-tag">'+esc(tag(id).name)+'</span>').join('')+'</div>' : ''; }
function resourcePriority(video) {
 const metadata=video.weightMetadata;
 if(metadata?.version!=='favorites-time365-collection5-v1')return 0;
 const published=Number(metadata.publishedDate),favorites=Number(metadata.favorites);
 if(!Number.isFinite(published)||published<=0||!Number.isFinite(favorites))return 0;
 const age=Math.max(0,(Date.now()/1000-published)/86400),songs=Math.max(1,Number(metadata.songCount)||1);
 return Math.round(Math.max(0,favorites)*(0.5+0.5*2**(-age/365))*(1+Math.max(songs-4,0)/4)**(-0.75)*100)/100;
}
function revueMetadataDetails(track) {
    const metadata = track.revueMetadata;
    if (!metadata || editMode) return '';
    const row = (label, value) => value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : '';
    const duration = metadata.durationSeconds == null ? '' : `${Math.floor(metadata.durationSeconds / 60)}:${String(metadata.durationSeconds % 60).padStart(2, '0')}`;
    return `<details class="revue-metadata"><summary>歌曲资料 · 角色与声优</summary><dl>${row('演唱组合', metadata.ensemble)}${row('学校', metadata.groups?.join('、'))}${row('演唱角色', metadata.credits?.map(item => item.character).join('、'))}${row('声优', metadata.credits?.map(item => item.voiceActor).join('、'))}${row('作词', metadata.lyricist)}${row('作曲', metadata.composer)}${row('编曲', metadata.arranger)}${row('时长', duration)}</dl><p>${metadata.credits?.map(item => `${esc(item.character)}（${esc(item.voiceActor)}）`).join('、')}</p><a href="${esc(metadata.sourceUrl)}" target="_blank" rel="noopener noreferrer">查看萌娘百科镜像站资料</a></details>`;
}
function card({ track, versions: vs }) { const resources = vs.flatMap(({ videos }) => videos), seen = new Set(), unique = resources.filter(v => !seen.has(v.id) && seen.add(v.id)).sort((a,b) => resourcePriority(b) - resourcePriority(a)), assigned = relatedTagIds(track), performers = singerDisplay(vs.map(({ version }) => version)), isExpanded = expandedVideos.includes(track.id), preferred = selectPreferredResource(unique), isFavorite = favorites.includes(track.id), isRevue = track.id.startsWith('revue-local:'); return `<article data-track-id="${esc(track.id)}" class="track-card ${editMode ? 'editing-card' : ''}" ${editMode ? `data-drop-track="${esc(track.id)}"` : ''}><header class="track-head"><div>${!editMode && preferred ? `<h2><a class="song-play-link" href="${esc(preferred.url)}" target="_blank" rel="noopener noreferrer" title="播放优先资源">${esc(track.title)}</a>${performers.full ? `<span class="track-performers-inline" title="${esc(performers.full)}">${esc(performers.short)}</span>` : ''}</h2>` : `<h2>${esc(track.title)}${performers.full ? `<span class="track-performers-inline" title="${esc(performers.full)}">${esc(performers.short)}</span>` : ''}</h2>`}${!editMode ? selectedSongTags(track, vs) : ''}${editMode ? `<div class="song-edit-tags">${assigned.map(id => `<span class="song-edit-tag">${esc(tag(id).name)}<button type="button" data-remove-song-tag="${esc(id)}" data-track-id="${esc(track.id)}" aria-label="删除标签">×</button></span>`).join('') || '<small>拖动左侧标签到这里</small>'}</div>` : ''}</div><div class="track-actions"><span class="resource-count">${unique.filter(video=>!resourceUnavailable(video)).length}个资源</span>${isRevue && !editMode ? `<button type="button" class="revue-search-button" data-revue-search="${esc(track.id)}">搜索 B 站</button>` : ''}${preferred ? AtlasKtv.button(preferred, true) : ''}${editMode ? `<button type="button" class="song-action-icon resource-toggle ${isExpanded ? 'expanded' : ''}" data-toggle-resources="${esc(track.id)}" aria-expanded="${isExpanded}" title="${isExpanded ? '收起资源' : '展开资源'}" aria-label="${isExpanded ? '收起资源' : '展开资源'}">⌄</button>` : ''}${editMode ? `<button type="button" class="song-action-icon" data-edit-song-name="${esc(track.id)}" title="修改歌曲与歌手名称" aria-label="修改歌曲与歌手名称">✎</button><button type="button" class="song-action-icon song-delete" data-delete-track="${esc(track.id)}" title="删除歌曲" aria-label="删除歌曲"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : `<button type="button" class="song-action-icon icon-button ${isFavorite ? 'liked' : ''}" data-fav="${track.id}" title="${isFavorite ? '取消收藏' : '收藏'}" aria-label="${isFavorite ? '取消收藏' : '收藏'}">♥</button><button type="button" class="song-action-icon resource-toggle ${isExpanded ? 'expanded' : ''}" data-toggle-resources="${esc(track.id)}" aria-expanded="${isExpanded}" title="${isExpanded ? '收起资源' : '展开资源'}" aria-label="${isExpanded ? '收起资源' : '展开资源'}">⌄</button>`}</div></header>${revueMetadataDetails(track)}${isRevue && !editMode ? '<div class="revue-search-results" role="status" hidden></div>' : ''}${isExpanded ? `<div class="video-list direct">${unique.map(videoRow).join('')}</div>` : ''}</article>`; }

function bindRevueSearch() {
    document.querySelectorAll('[data-revue-search]').forEach(button => button.onclick = async event => {
        event.stopPropagation();
        const track = tracks.find(item => item.id === button.dataset.revueSearch);
        const panel = button.closest('.track-card')?.querySelector('.revue-search-results');
        if (!track || !panel) return;
        button.disabled = true;
        panel.hidden = false;
        panel.textContent = `正在搜索 B 站：${track.title}`;
        try {
            const response = await fetch(`${searchApiBase}/api/bilibili-search?keyword=${encodeURIComponent(track.title)}&spec=4`);
            const data = await readBilibiliSearchResponse(response);
            if (!response.ok || !data.success) throw new Error(data.message || '搜索失败');
            const items = data.items || [];
            panel.innerHTML = `<p>找到 ${items.length} 个视频候选；仅供核对，不会自动录入。</p>${items.map(item => {
                const url = /^https:\/\/(?:www\.)?bilibili\.com\/video\//.test(item.url || '') ? item.url : '';
                return `<article class="bilibili-search-item"><div><strong>${esc(item.title)}</strong><small>${esc(item.author || '未知 UP 主')} · ${esc(item.duration || '未知时长')}</small></div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">预览</a>` : ''}</article>`;
            }).join('')}`;
        } catch (error) { panel.textContent = `搜索失败：${error.message}`; }
        finally { button.disabled = false; }
    });
}

function adminTags(ids, group, multi = false) { return `<div class="admin-tags">${ids.map(id => `<button type="button" class="tag" data-admin-tag="${id}" data-group="${group}" ${multi ? 'data-multi="true"' : ''}>${tag(id).name}</button>`).join('')}</div>`; }

function admin() {
 const template = 'data:text/csv;charset=utf-8,%EF%BB%BF%E6%AD%8C%E6%9B%B2%E5%90%8D%E7%A7%B0%2C%E6%AD%8C%E6%89%8B%0A';
 return `<section class="admin-page song-entry-panel"><div class="admin-wrap auto-import-wrap"><div class="admin-intro"><h2>添加歌曲</h2></div><section class="auto-import-panel"><div class="entry-mode-switch" role="group" aria-label="歌曲录入方式"><button type="button" data-entry-mode="single" aria-pressed="true">单首添加</button><button type="button" data-entry-mode="batch" aria-pressed="false">批量添加</button></div><input type="checkbox" id="adminMultiImport" aria-controls="adminBatchImport" aria-expanded="false" hidden><div data-admin-single><div class="single-import-fields"><label for="aTitle">歌曲名称<input id="aTitle" autocomplete="off" placeholder="填写正式歌名"></label><label for="aPerformer">歌手/乐队<input id="aPerformer" autocomplete="off" placeholder="选填；多位歌手用「、」分隔"></label></div><div class="entry-action-row"><small id="bilibiliSearchStatus" class="field-help" role="status">歌名必填；歌手可留空，多位歌手用「、」分隔。</small><button type="button" class="batch-search-button" id="bilibiliSearchButton">添加歌曲</button></div><div id="bilibiliSearchResults" class="bilibili-search-results" hidden></div></div><div id="adminBatchImport" data-admin-batch hidden><div class="csv-import-head"><div><strong>上传歌曲清单</strong><small>CSV 两列：歌名、歌手/乐队（可留空）；多位歌手用「、」分隔</small></div><a href="${template}" download="nicokara-import-template.csv">下载模板</a></div><label class="csv-file-button"><span>选择文件或拖放 CSV 到此处</span><input id="batchCsvFile" type="file" accept=".csv,text/csv"></label><div id="batchCsvPreview" class="csv-preview" role="status">尚未选择文件</div><div class="entry-action-row"><small id="batchSongStatus" class="field-help">新增歌曲标记为“新录入的歌曲”。</small><button type="button" class="batch-search-button" id="batchCsvImport" disabled>添加歌曲清单</button></div></div><div id="adminSaved" class="saved" role="status" hidden></div></section></div></section>`;
}



