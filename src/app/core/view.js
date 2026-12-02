function resourceUnavailable(video) {
    return !video || video.available === false || video.resourceCheck?.status === 'unavailable' || (video.tagIds || []).includes('resource-unavailable');
}
function resourceCheckEligible(video) {
    return !!video && (!resourceUnavailable(video) || video.resourceCheck?.reasonCode === 'owner_only');
}
const resourcePreferences = {owner:'', values:{}, busy:false, loading:false};
const rejectedSongResources = new Set();
async function loadResourcePreferences() {
    const owner=currentUser;
    resourcePreferences.owner='';resourcePreferences.values={};
    if(!owner||!cloud.getResourcePreferences)return;
    resourcePreferences.loading=true;
    try {
        const values=await cloud.getResourcePreferences();
        if(currentUser!==owner)return;
        resourcePreferences.owner=owner;resourcePreferences.values=values||{};
    } catch(error) { if(currentUser===owner)showEditNotice('偏好资源同步失败：'+error.message); }
    finally { resourcePreferences.loading=false; }
}
function preferredResourceId(trackId) {
    return currentUser&&resourcePreferences.owner===currentUser&&Object.hasOwn(resourcePreferences.values,trackId)?resourcePreferences.values[trackId]:undefined;
}
function songResources(trackId) {
    return (versionsByTrack.get(trackId)||[]).flatMap(version=>videosByVersion.get(version.id)||[]).sort((a,b)=>resourcePriority(b)-resourcePriority(a));
}
function resourcePreferenceButton(video) {
    const trackId=versions.find(version=>version.id===video.songVersionId)?.trackId;
    if(!trackId||editMode)return '';
    const chosen=preferredResourceId(trackId)===video.id;
    return `<button type="button" class="resource-preference" data-prefer-resource="${esc(video.id)}" data-prefer-track="${esc(trackId)}" aria-pressed="${chosen}" aria-label="${chosen?'取消偏好资源':'设为偏好资源'}" ${resourcePreferences.busy||resourcePreferences.loading||(!chosen&&resourceUnavailable(video))?'disabled':''} title="${chosen?'取消偏好资源':'设为偏好资源'}"><svg width="18" height="18" viewBox="0 0 24 24" fill="${chosen?'currentColor':'none'}" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91Z"/></svg></button>`;
}
function bindResourcePreferences() {
    document.querySelectorAll('[data-prefer-resource]').forEach(button=>button.onclick=async()=>{
        if(resourcePreferences.busy||resourcePreferences.loading||!requireUserLogin())return;
        const owner=currentUser,trackId=button.dataset.preferTrack,videoId=preferredResourceId(trackId)===button.dataset.preferResource?null:button.dataset.preferResource;
        resourcePreferences.busy=true;render();
        try {
            if(!cloud.setResourcePreference)throw new Error('当前服务不支持保存偏好资源');
            await cloud.setResourcePreference(trackId,videoId);
            if(currentUser!==owner)return;
            if(resourcePreferences.owner!==owner){resourcePreferences.owner=owner;resourcePreferences.values={};}
            if(videoId===null)delete resourcePreferences.values[trackId];else resourcePreferences.values[trackId]=videoId;
            showEditNotice(videoId?'已设置偏好资源':'已取消偏好资源');
        }catch(error){showEditNotice('偏好资源保存失败：'+error.message);}
        finally{resourcePreferences.busy=false;render();}
    });
}
function selectPreferredResource(resources,trackId) {
    const usable = resources.filter(video => !resourceUnavailable(video));
    const candidates=usable.filter(video=>!rejectedSongResources.has(video.id));
    return candidates.find(video=>video.id===preferredResourceId(trackId)) || candidates.find(video => (video.tagIds || []).includes('on')) || candidates[0];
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
function filterSongEntries(chosen, value, {includeVersionless = false} = {}) {
    const terms = searchTerms(value);
    const required = [], alternatives = new Map();
    for (const id of chosen) {
        const label = tags.find(item => item.id === id);
        if (!label) continue;
        const {scope, group} = tagPlacement(label), dimension = filterDimension(scope, group);
        if (isAlternativeFilterDimension(dimension)) {
            if (!alternatives.has(dimension)) alternatives.set(dimension, []);
            alternatives.get(dimension).push(label);
        } else required.push([label]);
    }
    required.push(...alternatives.values());
    const results = tracks.flatMap(track => {
        const sourceVersions = versionsByTrack.get(track.id) || [];
        const candidates = sourceVersions.length || !includeVersionless ? sourceVersions : [{tagIds: []}];
        const titleMatches = matchesSearchFields([track.title], terms);
        const versions = candidates.flatMap(version => {
            const all = typeof videosByVersion === 'undefined' ? [] : videosByVersion.get(version.id) || [];
            const matchesTags = resource => required.every(group => group.some(({id, scope}) =>
                ((scope === 'track' || scope === 'custom') && track.tagIds?.includes(id)) ||
                ((scope === 'songVersion' || scope === 'custom') && version.tagIds?.includes(id)) ||
                ((scope === 'video' || scope === 'custom') && resource?.tagIds?.includes(id))));
            const inheritedMatch = matchesTags(null);
            const visible = titleMatches && inheritedMatch ? all : all.filter(resource => (inheritedMatch || matchesTags(resource)) &&
                (titleMatches || matchesSearchFields([track.title, resource.title], terms)));
            if (!visible.length && !(titleMatches && inheritedMatch)) return [];
            return [{version, videos: visible}];
        });
        return versions.length ? [{track, versions}] : [];
    });
    return sortSongSearchResults(results, value, result => result.track.title);
}
function filter(extra) {
    const cacheKey = JSON.stringify([query, [...(extra || selected)].sort()]);
    if (filterResultCache.has(cacheKey)) return filterResultCache.get(cacheKey);
    const sorted = filterSongEntries(extra || selected, query);
    if (filterResultCache.size >= 16) filterResultCache.clear();
    filterResultCache.set(cacheKey, sorted); return sorted;
}

const contextualTagCounts = new WeakMap();
function libraryFilterCounts(results) {
    const counts = {songs: new Map(), resources: new Map()};
    const favoriteIds = page === 'favorites' ? new Set(typeof activeFavoriteIds === 'function' ? activeFavoriteIds() : favorites) : null;
    const add = (ids, labels, scope) => {
        for (const id of labels || []) {
            const definition = tagsById.get(id);
            if (definition?.scope === scope || definition?.scope === 'custom') ids.add(id);
        }
    };
    for (const {track, versions} of results) {
        const songIds = new Set();
        for (const {version, videos} of versions) {
            const allFavorite = !favoriteIds || favoriteIds.has(track.id) || favoriteIds.has(version.id);
            const visible = allFavorite ? videos : videos.filter(video => favoriteIds.has(video.id));
            if (!allFavorite && !visible.length) continue;
            const common = new Set();
            add(common, track.tagIds, 'track');
            add(common, version.tagIds, 'songVersion');
            for (const id of common) songIds.add(id);
            for (const video of visible) {
                add(songIds, video.tagIds, 'video');
                if (resourceUnavailable(video)) continue;
                const ids = new Set(common);
                add(ids, video.tagIds, 'video');
                for (const id of ids) counts.resources.set(id, (counts.resources.get(id) || 0) + 1);
            }
        }
        for (const id of songIds) counts.songs.set(id, (counts.songs.get(id) || 0) + 1);
    }
    return counts;
}

function catalogFilterCounts(ids) {
    if (!ids.length && !query.trim() && page !== 'favorites') return {songs: tagTrackCounts, resources: tagResourceCounts};
    if (!contextualTagCounts.has(countCache)) contextualTagCounts.set(countCache, new Map());
    const views = contextualTagCounts.get(countCache), key = JSON.stringify(ids);
    if (!views.has(key)) views.set(key, libraryFilterCounts(filter(ids)));
    return views.get(key);
}
function count(id) { return catalogFilterCounts(selected).songs.get(id) || 0; }
function resourceCount(id) { return catalogFilterCounts(selected).resources.get(id) || 0; }

const sidebarTagGroups={song:['企划','系列与组合','歌手/乐队','收录状态','歌曲自定义'],resource:['UP主','人声','视频类型','审核状态','个性化标签'],shared:['自定义标签']};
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

const filterDimensions = [['series', '系列'], ['performers', '歌手'], ['attributes', '属性'], ['uploaders', 'UP主']];
const activeFilterDimension = {catalog: 'series', tasks: 'attributes'};
let catalogFilterDimensionChosen = false;

function filterDimension(scope, group) {
    if (scope === 'song') {
        if (group === '企划' || group === '系列与组合') return 'series';
        if (group === '歌手/乐队') return 'performers';
    }
    if (scope === 'resource' && group === 'UP主') return 'uploaders';
    return 'attributes';
}

function isAlternativeFilterDimension(dimension) {
    return dimension === 'series' || dimension === 'performers';
}

function filterOptionGroups(labels, chosen, value, dimension, songCount, editing) {
    const terms = searchTerms(value), groups = new Map();
    const addGroup = (scope, name) => {
        const key = scope + ':' + name;
        if (!groups.has(key)) groups.set(key, {scope, name, labels: []});
        return groups.get(key);
    };
    for (const scope of Object.keys(sidebarTagGroups)) {
        for (const name of availableSidebarGroups(scope)) {
            if (filterDimension(scope, name) === dimension) addGroup(scope, name);
        }
    }
    for (const label of labels) {
        const {scope, group} = tagPlacement(label);
        if (filterDimension(scope, group) !== dimension) continue;
        if (!editing && !chosen.has(label.id) && !songCount(label.id)) continue;
        const entry = addGroup(scope, group);
        if (matchesSearchFields([label.name, ...(label.aliases || [])], terms)) entry.labels.push(label);
    }
    const order = (a, b) => {
        const dragOrder = editing && !batchMode ? (a.sidebarOrder ?? Infinity) - (b.sidebarOrder ?? Infinity) : 0;
        return dragOrder || songCount(b.id) - songCount(a.id) || a.name.localeCompare(b.name);
    };
    const visible = [...groups.values()].filter(section => section.labels.length || (editing && !terms.length));
    if (dimension === 'attributes') visible.sort((a, b) => Number(b.name === '人声') - Number(a.name === '人声'));
    return visible.map(section => ({...section, labels: section.labels.sort(order)}));
}

function filterRowsMarkup(groups, chosen, songCount, videoCount, editing, kind) {
    const attribute = kind === 'catalog' ? 'data-tag' : 'data-resource-filter';
    return groups.map(({scope, name, labels}) => `<section class="filter-group" data-label-group="${esc(name)}" data-sidebar-scope="${scope}" data-sidebar-group="${esc(name)}">
        <h3>${esc(name)}${editing ? `<button type="button" class="icon-button" data-delete-tag-group="${esc(name)}" data-delete-group-scope="${scope}" aria-label="删除分组：${esc(name)}">×</button>` : ''}</h3>
        ${labels.map(label => `<div class="filter-row"><label class="filter-option" title="${esc(label.name)}"${editing ? ` draggable="true" data-drag-tag="${esc(label.id)}"` : ''}>
            <input type="checkbox" ${attribute}="${esc(label.id)}" ${chosen.has(label.id) ? 'checked' : ''}>
            <span class="filter-name">${esc(label.name)}</span>
            <small aria-hidden="true">${songCount(label.id)} / ${videoCount(label.id)}</small>
        </label>${editing ? `<button type="button" class="icon-button tag-edit-button" data-edit-tag="${esc(label.id)}" aria-label="编辑标签：${esc(label.name)}">✎</button>` : ''}</div>`).join('') || '<p class="filter-empty">拖动标签到这里</p>'}
    </section>`).join('') || '<p class="filter-empty">没有匹配的标签</p>';
}

function filterPanelMarkup(kind, labels, chosen, value, songCount, videoCount, resultCount, editing = false, groups = null) {
    const dimension = activeFilterDimension[kind], id = kind === 'catalog' ? 'filter-panel' : 'resource-filter-panel';
    groups ??= filterOptionGroups(labels, chosen, value, dimension, songCount, editing);
    const selectedByDimension = new Map();
    for (const label of labels) {
        if (!chosen.has(label.id)) continue;
        const {scope, group} = tagPlacement(label), key = filterDimension(scope, group);
        selectedByDimension.set(key, (selectedByDimension.get(key) || 0) + 1);
    }
    return `<aside id="${id}" class="filter-panel" data-filter-context="${kind}" data-result-count="${resultCount}" aria-label="${kind === 'catalog' ? '曲库筛选' : '任务筛选'}">
      <div class="filter-tabs tablist" role="tablist" aria-label="筛选维度">
        ${filterDimensions.map(([key, title]) => `<button type="button" role="tab" id="${id}-${key}" data-filter-dimension="${key}" aria-selected="${key === dimension}" tabindex="${key === dimension ? 0 : -1}">${title}${selectedByDimension.has(key) ? ' · ' + selectedByDimension.get(key) : ''}</button>`).join('')}
      </div>
      <div class="filter-body" role="tabpanel" aria-labelledby="${id}-${dimension}">
        <div class="filter-search-row">
          <label class="search-box"><input type="search" data-filter-query ${kind === 'catalog' ? 'id="tagQuery"' : 'data-resource-tag-query'} value="${esc(value)}" placeholder="搜索标签" aria-label="搜索标签"></label>
          ${editing ? '<form class="custom-tag-creator"><input data-new-custom-tag placeholder="新标签名称" aria-label="新标签名称" required><button type="submit" data-create-custom-tag>新建</button></form>' : ''}
          <div class="filter-legend"><span>${groups.reduce((sum, group) => sum + group.labels.length, 0)} 项</span><span>曲目 / 资源</span></div>
        </div>
        <div class="filter-options tag-groups">${filterRowsMarkup(groups, chosen, songCount, videoCount, editing, kind)}</div>
      </div>
      <footer class="filter-footer"><span>已选 ${chosen.size} 项</span><button type="button" class="text-button" data-clear-filters ${kind === 'catalog' ? 'id="clear"' : 'data-resource-reset-filters'} ${chosen.size ? '' : 'disabled'}>清空</button></footer>
    </aside>`;
}

function excludeCurrentAlternatives(ids, dimension) {
    if (!isAlternativeFilterDimension(dimension)) return ids;
    return ids.filter(id => {
        const label = tags.find(item => item.id === id);
        if (!label) return false;
        const {scope, group} = tagPlacement(label);
        return filterDimension(scope, group) !== dimension;
    });
}

function catalogFilterPanel(resultCount) {
    ensureVocalTagDefinitions();
    ensureUploaderTagDefinitions();
    const labels = tags.filter(label => label.id !== 'settings-sidebar-groups' && !label.mergedInto);
    const chosen = new Set(selected);
    const optionsFor = dimension => {
        const facets = excludeCurrentAlternatives(selected, dimension);
        const counts = facets.length === selected.length ? null : catalogFilterCounts(facets);
        const songCount = counts ? id => counts.songs.get(id) || 0 : count;
        const videoCount = counts ? id => counts.resources.get(id) || 0 : resourceCount;
        return {songCount, videoCount, groups: filterOptionGroups(labels, chosen, tagQuery, dimension, songCount, editMode)};
    };
    let options = optionsFor(activeFilterDimension.catalog);
    if (!options.groups.length && !catalogFilterDimensionChosen && !editMode && !tagQuery.trim() && !query.trim()) {
        for (const [dimension] of filterDimensions) {
            if (dimension === activeFilterDimension.catalog) continue;
            const candidate = optionsFor(dimension);
            if (!candidate.groups.length) continue;
            activeFilterDimension.catalog = dimension;
            options = candidate;
            break;
        }
    }
    return filterPanelMarkup('catalog', labels, chosen, tagQuery, options.songCount, options.videoCount, resultCount, editMode, options.groups);
}

function filterTrigger(kind, size) {
    return `<button type="button" class="filter-trigger" data-open-filters="${kind}" aria-controls="filter-drawer" aria-expanded="false">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M7 12h10M10 18h4"/></svg>筛选${size ? ' · ' + size : ''}
    </button>`;
}

function activeFilterChips(kind, ids) {
    if (!ids.length) return '';
    return `<div class="selected-box" aria-label="已选筛选条件">${ids.map(id => `<button type="button" class="filter-chip" data-remove-filter="${esc(id)}" data-filter-kind="${kind}" aria-label="移除筛选：${esc(tag(id)?.name || id)}">${esc(tag(id)?.name || id)} <span aria-hidden="true">×</span></button>`).join('')}
      <button type="button" class="text-button" data-clear-filters data-filter-kind="${kind}">清空</button></div>`;
}

function topbarMarkup(navigationDisabled) {
    const skin = window.NicokaraSkin?.get() || 'pink';
    const taskPage = page === 'resource-search' || page === 'admin';
    const current = active => active ? ' aria-current="page"' : '';
    return `<header class="topbar"><div class="topbar-inner">
      <button type="button" class="brand" data-page="library"${navigationDisabled}><span class="brand-mark" aria-hidden="true">N</span><strong>NICOKARA ATLAS</strong></button>
      <nav class="primary-nav" aria-label="主要导航">
        <button type="button" data-page="library"${current(page === 'library')}${navigationDisabled}>曲库</button>
        <button type="button" data-page="favorites"${current(page === 'favorites')}${navigationDisabled}>收藏</button>
        <button type="button" data-admin-page${current(taskPage)}${navigationDisabled}>任务</button>
      </nav>
      <div class="topbar-tools">
        <button type="button" data-edit-mode aria-pressed="${editMode}"${navigationDisabled}>${editMode ? '退出编辑' : '编辑'}</button>
        <button type="button" data-backup${navigationDisabled}>备份</button>
        ${AtlasKtv.controls()}
        <button type="button" class="account-button" data-account title="${currentUser ? esc(currentUser) : '登录'}"${navigationDisabled}>${currentUser ? esc(currentUser) : '登录'}</button>
      </div>
      <div class="skin-switch" role="group" aria-label="皮肤">
          <button type="button" data-set-skin="pink" aria-pressed="${skin === 'pink'}">樱粉</button>
          <button type="button" data-set-skin="blue" aria-pressed="${skin === 'blue'}">蔚蓝</button>
      </div>
    </div></header>`;
}

function editBannerMarkup() {
    return !editMode ? '' : `<section class="edit-banner" aria-label="编辑操作"><div class="edit-banner-inner">
      <div><strong>编辑模式</strong> <span>${hasUnsavedEditChanges() ? '有未保存的修改' : '没有未保存的修改'}</span></div>
      <div class="edit-banner-actions"><button type="button" data-undo-edit>撤回上一步</button><button type="button" data-cancel-edit>取消</button><button type="button" class="primary-button" data-save-edit>保存更改</button></div>
    </div></section>`;
}

function catalogMarkup(results, pagedResults, total, songPages) {
    const allExpanded = pagedResults.length && pagedResults.every(({track}) => expandedVideos.includes(track.id));
    return `<main class="main-grid" aria-label="${page === 'favorites' ? '收藏' : '曲库'}">
      <div class="filter-sidebar" data-filter-home="catalog">${catalogFilterPanel(results.length)}</div>
      <section class="content" aria-label="曲目目录">
        ${favoriteCollectionToolbar()}
        <div class="catalog-view" ${page === 'favorites' ? `role="tabpanel" aria-label="${esc(currentFavoriteCollection()?.name || '默认收藏夹')}"` : ''}>
        <div class="catalog-header">
          <div class="catalog-search-row">
            ${filterTrigger('catalog', selected.length)}
            <label class="search-box"><input type="search" id="search" autocomplete="off" value="${esc(query)}" placeholder="搜索歌曲或资源" aria-label="搜索歌曲或资源"></label>
          </div>
          ${activeFilterChips('catalog', selected)}
          <div class="results-toolbar">
            <span>${results.length.toLocaleString('zh-CN')} 首歌曲 · ${total.toLocaleString('zh-CN')} 个资源</span>
            <div class="library-view-tools">
              <button type="button" data-expand-all>${allExpanded ? '收起本页资源' : '展开本页资源'}</button>
              <label>每页 <select data-page-size aria-label="每页曲目数量">${[20, 50, 100, 500, 1000].map(size => `<option value="${size}" ${pageSize === size ? 'selected' : ''}>${size}</option>`).join('')}</select> 首</label>
            </div>
          </div>
        </div>
        <div class="results-list">${results.length ? pagedResults.map(card).join('') : '<p class="empty">没有匹配的歌曲</p>'}</div>
        ${songPages > 1 ? `<div class="song-pagination"><button type="button" data-song-page="${songPage - 1}" ${songPage === 1 ? 'disabled' : ''}>上一页</button><span>${songPage} / ${songPages}</span><button type="button" data-song-page="${songPage + 1}" ${songPage === songPages ? 'disabled' : ''}>下一页</button><form class="page-jump"><label>跳至 <input type="number" min="1" max="${songPages}" value="${songPage}" aria-label="页码"> 页</label><button type="submit">跳转</button></form></div>` : ''}
          </div>
      </section></main>`;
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
    if (expandAll) expandAll.textContent = [...root.querySelectorAll('[data-toggle-resources]')].every(button => expandedVideos.includes(button.dataset.toggleResources)) ? '收起本页资源' : '展开本页资源';
    root.querySelectorAll('[data-copy-resource]').forEach(button => button.onclick = () => copyPlainLink(button.dataset.copyResource));
    root.querySelectorAll('[data-fav]').forEach(button => button.onclick = event => { event.stopPropagation(); void toggleFav(button.dataset.fav, button); });
    root.querySelectorAll('[data-copy-video]').forEach(button => button.onclick = event => { event.preventDefault(); copyVideoLink(button.dataset.copyTitle, button.dataset.copyVideo); });
    bindPaging();
    bindCardClickSelection();
    bindResourcePreferences();
    if (focusedResource) [...root.querySelectorAll('[data-toggle-resources]')].find(button => button.dataset.toggleResources === focusedResource)?.focus({preventScroll:true});
}
function favoriteResults(results) {
    const favoriteIds = new Set(typeof activeFavoriteIds === 'function' ? activeFavoriteIds() : favorites);
    results = results.map(r => ({ ...r, versions: r.versions.flatMap(v => {
        if (favoriteIds.has(r.track.id) || favoriteIds.has(v.version.id)) return [v];
        const matched = v.videos.filter(video => favoriteIds.has(video.id));
        return matched.length ? [{...v,videos:matched}] : [];
    }) })).filter(r => r.versions.length);
    const favoriteRanks = new Map(favoriteViewTrackOrder().map((id,index)=>[id,index]));
    results.sort((a,b)=>(favoriteRanks.get(a.track.id)??Infinity)-(favoriteRanks.get(b.track.id)??Infinity));
    return results;
}

function render() {
    if(!currentUser && ["favorites","admin","resource-search"].includes(page))page="library";
    const filterState = captureFilterPanel();
    clearLibraryViewUpdate();
    recordEditUndo();
    document.title = 'NICOKARA ATLAS';
    if (editMode) rebuildIndexes();
    document.body.classList.toggle('edit-mode', editMode);
    const nextCountContext = JSON.stringify([libraryRevision, query, [...selected].sort(), page, page === 'favorites' ? [favorites,typeof activeFavoriteIds === 'function' ? activeFavoriteIds() : favorites] : []]);
    if (countContext !== nextCountContext) { countCache = {}; countContext = nextCountContext; }
    let results = filter();
    if (page === 'favorites') results = favoriteResults(results);
    if (showNewOnly)
        results = results.filter(result => result.versions.some(version => version.videos.some(video => (video.tagIds || []).includes('pending-review'))));
    if (showUnrecordedOnly)
        results = results.filter(result => !(versionsByTrack.get(result.track.id) || []).some(version => (videosByVersion.get(version.id) || []).length));
    const total = results.reduce((n, r) => n + r.versions.reduce((sum, v) => sum + v.videos.filter(video=>!resourceUnavailable(video)).length, 0), 0), songPages = Math.max(1, Math.ceil(results.length / pageSize));
    if (songPage > songPages)
        songPage = songPages;
    const pagedResults = results.slice((songPage - 1) * pageSize, songPage * pageSize);
    const navigationDisabled = researching ? ' disabled aria-disabled="true" title="请等待当前操作完成"' : '';
    root.innerHTML = `<div class="app">${topbarMarkup(navigationDisabled)}${editBannerMarkup()}${AtlasKtv.status()}
      ${page === 'resource-search' || page === 'admin' ? resourceSearchPage() : catalogMarkup(results, pagedResults, total, songPages)}</div>`;
    mountDrawerPanel();
    setupBackupButton();
    updateSyncStatus();
    root.querySelectorAll('[data-save-edit], [data-cancel-edit]').forEach(button => { button.disabled = researching; });
    setupLibraryTools(results, pagedResults);
    displayResourceSearchProgress();
    displayVocalProgress();
    displayResourceChecks();
    if(typeof refreshTaskProgressOnPageChange==='function')refreshTaskProgressOnPageChange(page);
    bind();
    bindTaskTabs();
    bindResourceSearch();
    bindNewMarkers();
    bindEditEnhancements();
    bindPaging();
    bindEditModeDnD();
    bindDurationCapture();
    bindImportReviews();
    bindFavoriteCollections();
    restoreFilterPanel(filterState);
}

function singerDisplay(songVersions, track) {
 const bandoriCover=(track?.tagIds||[]).some(id=>id==='bandori-cover'||tag(id)?.name==='邦多利翻唱');
 const bandoriBand=/^(?:Poppin['’]Party|Afterglow|Pastel[＊*✽]Palettes|Roselia|ハロー、ハッピーワールド[！!]|RAISE A SUILEN|Morfonica|MyGO!!!!!|Ave Mujica)(?=$|\s*[×·]|\s+cover$)/;
 const annotate=name=>bandoriCover&&bandoriBand.test(name)&&! /\bcover$/i.test(name)?`${name} cover`:name;
 const names=[...new Set([...songVersions.flatMap(version=>{
  if(version.bandoriCoverSource)return [(version.displayName||'').replace(/\s+cover$/i,'')+' cover'];
  const creditNames=(version.tagIds||[]).filter(id=>id.startsWith('performer-')).map(id=>tag(id)?.name).filter(Boolean);
  const display=version.displayName||'';
  if(creditNames.length&&['、',' × ',' · '].some(separator=>creditNames.join(separator)===display))return creditNames.map(annotate);
  return (bandoriBand.test(display)?[display]:display.split('、')).map(name=>name.trim()).filter(Boolean).map(annotate);
 }),...songVersions.flatMap(version=>(version.bandoriCoverCredits||[]).map(credit=>credit.performerNames.join('、')+' cover'))])];
 const originals=names.filter(name=>! /\scover$/i.test(name)),covers=names.filter(name=>/\scover$/i.test(name));
 const joinGroups=(original,cover)=>[original.join('、'),cover.join('　　')].filter(Boolean).join('　　');
 const shorten=group=>group.slice(0,3).map((name,index)=>name+(index===2&&group.length>3?'等':''));
 return {full:joinGroups(originals,covers),short:joinGroups(shorten(originals),shorten(covers))};
}
function relatedTagIds(track) { const vs = versionsByTrack.get(track.id) || []; return [...new Set([...(track.tagIds || []), ...vs.flatMap(v => v.tagIds)])].filter(id => !id.startsWith('performer-') && !id.startsWith('uploader-') && ['track', 'songVersion', 'custom'].includes(tag(id)?.scope)); }

const atlasIconPaths = {
    chevron: '<path d="m6 9 6 6 6-6"/>',
    heart: '<path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1Z"/>',
    edit: '<path d="m15 5 4 4M4 20l4.3-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'
};
function atlasIcon(name) {
    return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${atlasIconPaths[name]}</svg>`;
}

function songSeriesNames(track) {
    const labels = (track.tagIds || []).map(id => tag(id)).filter(Boolean);
    return [...new Set(labels.filter(label => label.scope === 'track' &&
        (label.id.startsWith('metadata-project:') || ['企划', '系列与组合', 'シリーズ'].includes(label.category))).map(label => label.name))];
}

function songMetaMarkup(track, performers) {
    const credits = new Set([performers.full, ...performers.full.split(/、|\u3000\u3000/u)]);
    const series = songSeriesNames(track).filter(name => !credits.has(name)).join(' / ');
    const meta = [performers.short, series].filter(Boolean).join(' · ');
    const full = [performers.full, series].filter(Boolean).join(' · ');
    return meta ? `<span class="track-performers-inline" title="${esc(full)}">${esc(meta)}</span>` : '';
}

function videoRow(v) {
    const meta = [String(v.platform || '').toLowerCase() === 'bilibili' ? '' : v.platform, v.duration, v.uploader ? 'UP 主：' + v.uploader : '', resourceUnavailable(v)&&(v.resourceCheck?.unavailableAt||v.resourceCheck?.checkedAt)?'失效检测：'+new Date(v.resourceCheck.unavailableAt||v.resourceCheck.checkedAt).toLocaleString('zh-CN'):''].filter(Boolean).map(esc).join(' · ');
    const sortedTagIds = [...new Set(v.tagIds)].filter(id => tag(id)&&(!resourceUnavailable(v)||!['on','off','vocal-unmarked','vocal-pending-confirmation'].includes(id))).sort((a,b) => Number(['on','off'].includes(a)) - Number(['on','off'].includes(b)) || tag(a).name.localeCompare(tag(b).name,'en',{sensitivity:'base'}));
    const filterTag = id => '<span class="mini-tag dark">'+esc(tag(id).name)+'</span>';
    const unavailable=resourceUnavailable(v);
    const unavailableLabel=v.resourceCheck?.reasonCode==='owner_only'?'仅 UP 主自己可见':'资源不可用';
    const failedAt=v.resourceCheck?.unavailableAt||v.resourceCheck?.checkedAt;
    const statusLabel=unavailable?'<span class="video-resource-status"><span class="mini-tag dark"'+(failedAt?' title="失效检测时间：'+esc(new Date(failedAt).toLocaleString('zh-CN'))+'"':'')+'>'+unavailableLabel+'</span></span>':'';
    const vocalLabels = sortedTagIds.filter(id => ['on','off','vocal-pending-confirmation'].includes(id)).map(id =>
        `<span class="vocal-${esc(id)}">${esc(tag(id).name)}</span>`).join(' / ');
    const vocals = vocalLabels ? `<span class="video-vocal-tags">${vocalLabels}</span>` : '';
    const labels = editMode
        ? sortedTagIds.filter(id=>!id.startsWith('uploader-')&&id!=='resource-unavailable').map(id=>'<span class="mini-tag dark">'+esc(tag(id).name)+'<button type="button" data-remove-video-tag="'+esc(id)+'" data-video-id="'+esc(v.id)+'" aria-label="删除标签">×</button></span>').join('') || ''
        : sortedTagIds.filter(id=>['audit-pending-delete','audit-pending-recheck'].includes(id)).map(filterTag).join('');
    return '<div class="video-row'+(editMode?' video-edit-row':' video-browse-row')+(resourceUnavailable(v)?' resource-unavailable':'')+'" data-resource-id="'+esc(v.id)+'"'+(editMode?' data-drop-video="'+esc(v.id)+'"':'')+'><div class="video-info"><a '+(resourceUnavailable(v)?'aria-disabled="true" data-resource-disabled="true" title="'+unavailableLabel+'"':'href="'+esc(v.url)+'" target="_blank" rel="noreferrer"')+' class="video-edit-link"><strong>'+esc(v.title)+'</strong></a><div class="video-meta">'+(meta?'<span class="resource-meta-text">'+meta+'</span>':'')+'<span class="video-tags'+(editMode?' edit-video-tags':'')+'">'+labels+statusLabel+'</span></div></div>'+(editMode?'<div class="video-edit-actions"><button type="button" class="video-move" data-move-video="'+esc(v.id)+'" aria-label="移动资源到其他歌曲">移动</button><button type="button" class="video-delete" data-delete-video="'+esc(v.id)+'" title="删除资源" aria-label="删除资源">×</button></div>':'<div class="video-resource-actions">'+vocals+resourcePreferenceButton(v)+AtlasKtv.button(v)+'</div>')+'</div>';
}

function bindPaging() {
    const pagination = document.querySelector('.song-pagination'), jump = pagination?.querySelector('.page-jump');
    if (jump) jump.onsubmit = event => {
        event.preventDefault();
        songPage = Number(jump.querySelector('input').value) || 1;
        window.scrollTo({top: 0});
        render();
    };
    pagination?.querySelectorAll('[data-song-page]').forEach(button => button.onclick = () => {
        songPage = Number(button.dataset.songPage);
        window.scrollTo({top: 0});
        render();
    });
    document.querySelectorAll('[data-toggle-resources]').forEach(button => button.onclick = () => {
        const id = button.dataset.toggleResources;
        expandedVideos = expandedVideos.includes(id) ? expandedVideos.filter(value => value !== id) : [...expandedVideos, id];
        refreshResourceCards([id]);
    });
}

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
function card({track, versions: matchedVersions}) {
    const seen = new Set(), unique = matchedVersions.flatMap(({videos}) => videos)
        .filter(video => !seen.has(video.id) && seen.add(video.id)).sort((a, b) => resourcePriority(b) - resourcePriority(a));
    const usable = unique.filter(video => !resourceUnavailable(video));
    const performers = singerDisplay(matchedVersions.map(({version}) => version), track);
    const id = esc(track.id), isExpanded = expandedVideos.includes(track.id), isFavorite = favorites.includes(track.id);
    const preferred = selectPreferredResource(usable, track.id);
    const ordering = typeof favoriteOrderActive === 'function' && favoriteOrderActive();
    const title = !editMode && preferred && !ordering ?
        `<a class="song-play-link" href="${esc(preferred.url)}" target="_blank" rel="noopener noreferrer" title="播放优先资源">${esc(track.title)}</a>` : esc(track.title);
    const favoriteLabel = typeof page !== 'undefined' && page === 'favorites' ? '管理收藏合集' : isFavorite ? '取消收藏' : '收藏到默认收藏夹';
    const vocals = ['on', 'off'].filter(type => usable.some(video => (video.tagIds || []).includes(type)));
    const vocalMarkup = vocals.length && !editMode ? `<span class="row-vocals" aria-label="${vocals.map(type => type === 'on' ? 'On Vocal' : 'Off Vocal').join(' / ')}">${vocals.map(type => `<span class="vocal-${type}">${type === 'on' ? 'On' : 'Off'}</span>`).join(' / ')}</span>` : '';

    const toggler = `<button type="button" class="icon-button song-action-icon resource-toggle" data-toggle-resources="${id}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? '收起资源' : '展开资源'}" ${unique.length ? '' : 'disabled'}>${atlasIcon('chevron')}</button>`;
    const editTags = editMode ? `<div class="song-edit-tags">${relatedTagIds(track).map(tagId => `<span class="song-edit-tag">${esc(tag(tagId).name)}<button type="button" data-remove-song-tag="${esc(tagId)}" data-track-id="${id}" aria-label="删除标签：${esc(tag(tagId).name)}">×</button></span>`).join('')}<button type="button" class="text-button" data-inline-tag="${id}" aria-expanded="false">＋ 标签</button></div>` : '';
    return `<article data-track-id="${id}" class="track-card${ordering ? ' favorite-order-card' : ''}${editMode ? ' editing-card' : ''}" ${editMode ? `data-drop-track="${id}"` : ''}>
      ${ordering ? favoriteOrderControls(track) : ''}
      <header class="track-head">
        <div class="track-info"><h2>${title}</h2><div class="track-meta">${songMetaMarkup(track, performers)}</div>${editTags || selectedSongTags(track, matchedVersions)}</div>
        <div class="track-actions">
          <div class="track-stats">${vocalMarkup}<span class="resource-count">${usable.length} 个资源</span></div>
          <div class="track-buttons">
          ${editMode ? `<button type="button" class="icon-button song-action-icon" data-edit-song-name="${id}" title="修改歌名与歌手" aria-label="修改歌名与歌手" aria-expanded="false">${atlasIcon('edit')}</button>
          <button type="button" class="icon-button song-action-icon song-delete" data-delete-track="${id}" aria-label="删除歌曲" title="删除歌曲">${atlasIcon('close')}</button>` :
          `${preferred ? AtlasKtv.button(preferred, true, track.id) : ''}
          <button type="button" class="icon-button song-action-icon${isFavorite ? ' liked' : ''}" data-fav="${id}" aria-pressed="${isFavorite}" title="${favoriteLabel}" aria-label="${favoriteLabel}">${atlasIcon('heart')}</button>`}
          ${toggler}
          </div>
        </div>
      </header>
      ${isExpanded ? `<div class="video-list direct">${unique.map(videoRow).join('')}</div>` : ''}
    </article>`;
}

function adminTags(ids, group, multi = false) { return `<div class="admin-tags">${ids.map(id => `<button type="button" class="tag" data-admin-tag="${id}" data-group="${group}" ${multi ? 'data-multi="true"' : ''}>${tag(id).name}</button>`).join('')}</div>`; }

function admin() {
 const songTagFields = [['aProject','企划',['企划']],['aGroup','组合 / 系列',['系列与组合','シリーズ']]].map(([id,label,categories]) => {
  const options = tags.filter(item => item.scope === 'track' && categories.includes(item.category) && item.status !== 'archived').sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  return `<label for="${id}"><span>${label}<span class="optional">选填</span></span><input id="${id}" list="${id}Options" autocomplete="off" aria-describedby="songEntryTagsHelp" placeholder="选择或输入标签"><datalist id="${id}Options">${options.map(item=>`<option value="${esc(item.name)}"></option>`).join('')}</datalist></label>`;
 }).join('');
 const template = 'data:text/csv;charset=utf-8,' + encodeURIComponent('﻿歌名,歌手或组合,企划,组合\r\n');
 return `<section class="admin-page song-entry-panel" id="task-add-song">
   <header class="admin-intro"><h2>添加歌曲</h2><div class="entry-mode-switch" role="group" aria-label="歌曲录入方式"><button type="button" data-entry-mode="single" aria-pressed="true">单首</button><button type="button" data-entry-mode="batch" aria-pressed="false">批量</button></div></header>
   <input type="checkbox" id="adminMultiImport" aria-controls="adminBatchImport" aria-expanded="false" hidden>
   <div data-admin-single>
     <div class="single-import-fields">
       <label for="aTitle">歌名<input id="aTitle" autocomplete="off" placeholder="输入歌名"></label>
       <label for="aPerformer"><span>歌手 / 乐队<span class="optional">选填</span></span><input id="aPerformer" autocomplete="off" placeholder="多位用顿号分隔"></label>
       ${songTagFields}
     </div>
     <div class="entry-action-row"><small id="songEntryTagsHelp" class="field-help">多个标签用顿号分隔。</small><small id="bilibiliSearchStatus" class="field-help" role="status"></small><button type="button" class="batch-search-button" id="bilibiliSearchButton">添加歌曲</button></div>
     <div id="bilibiliSearchResults" class="bilibili-search-results" hidden></div>
   </div>
   <div id="adminBatchImport" data-admin-batch hidden>
     <div class="csv-import-head"><div><strong>上传歌曲清单</strong><small>CSV 包含歌名、歌手、企划、组合，仅歌名必填。</small></div><a href="${template}" download="nicokara-import-template.csv">下载模板</a></div>
     <label class="csv-file-button"><span>选择或拖入 CSV 文件</span><input id="batchCsvFile" type="file" accept=".csv,text/csv"></label>
     <div id="batchCsvPreview" class="csv-preview" role="status">未选择文件</div>
     <div class="entry-action-row"><small id="batchSongStatus" class="field-help" role="status"></small><button type="button" class="batch-search-button" id="batchCsvImport" disabled>导入清单</button></div>
   </div>
   <div id="adminSaved" class="saved" role="status" hidden></div>
 </section>`;
}



