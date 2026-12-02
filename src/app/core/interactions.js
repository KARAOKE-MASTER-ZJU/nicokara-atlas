// Browser application: interactions. See src/app/README.md.
function showEditNotice(message) {
    document.querySelector('.edit-notice')?.remove();
    const notice = document.createElement('div');
    notice.className = 'edit-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = message;
    const host = document.querySelector('.auth-overlay[open]') || document.querySelector('.filter-drawer[open]') || document.body;
    host.append(notice);
    setTimeout(() => notice.remove(), 2400);
}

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

function bindEditEnhancements() {
    bindSongNameEditing();
    const undo = document.querySelector('[data-undo-edit]');
    if (undo) {
        undo.disabled = !editUndoHistory.length || researching;
        undo.onclick = undoEditOperation;
    }
}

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
    const showDropHints = el => {
        clearTagDropHints();
        const affected = droppedTagTargets(el.dataset.dropVideo || el.dataset.dropTrack, draggedTagId, el.hasAttribute('data-drop-video') ? 'video' : 'track');
        const songIds = new Set(affected.filter(item => tracks.includes(item)).map(item => item.id));
        for (const item of affected.filter(item => versions.includes(item))) songIds.add(item.trackId);
        const videoIds = new Set(affected.filter(item => videos.includes(item)).map(item => item.id));
        document.querySelectorAll('[data-drop-track], [data-drop-video]').forEach(target => {
            if (target.hasAttribute('data-drop-video') ? videoIds.has(target.dataset.dropVideo) : songIds.has(target.dataset.dropTrack)) target.classList.add('tag-drop-preview');
        });
        el.classList.add('drag-over');
    };
    document.querySelectorAll('[data-drop-track], [data-drop-video]').forEach(el => {
        el.addEventListener('dragover', event => {
            if (!draggedTagId || !tag(draggedTagId)) return;
            event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
            showDropHints(el);
        });
        el.addEventListener('dragleave', event => {
            event.stopPropagation();
            if (!el.contains(event.relatedTarget)) clearTagDropHints();
        });
        el.addEventListener('drop', event => {
            event.preventDefault(); event.stopPropagation();
            const id = event.dataTransfer.getData('text/plain') || draggedTagId;
            clearTagDropHints(); draggedTagId = '';
            if (id && tag(id)) applyDroppedTag(el.dataset.dropVideo || el.dataset.dropTrack, id, el.hasAttribute('data-drop-video') ? 'video' : 'track');
        });
    }); document.querySelectorAll('[data-delete-track]').forEach(el => el.onclick = () => deleteTrack(el.dataset.deleteTrack)); document.querySelectorAll('[data-remove-song-tag]').forEach(el => el.onclick = event => { event.stopPropagation(); removeSongTag(el.dataset.trackId, el.dataset.removeSongTag); }); document.querySelectorAll('[data-move-video]').forEach(el=>el.onclick=event=>{event.preventDefault();event.stopPropagation();showMoveResource(el.dataset.moveVideo);}); document.querySelectorAll('[data-delete-video]').forEach(el => el.onclick = event => { event.stopPropagation(); deleteVideo(el.dataset.deleteVideo); }); document.querySelectorAll('[data-remove-video-tag]').forEach(el => el.onclick = event => { event.stopPropagation(); removeVideoTag(el.dataset.videoId, el.dataset.removeVideoTag); }); }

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
function bindTabKeys(tablist) {
    tablist.onkeydown = event => {
        const tabs = [...tablist.querySelectorAll('[role="tab"]:not(:disabled)')];
        const index = tabs.indexOf(event.target);
        if (index < 0) return;
        const target = ({
            ArrowRight: tabs[(index + 1) % tabs.length],
            ArrowLeft: tabs[(index - 1 + tabs.length) % tabs.length],
            Home: tabs[0],
            End: tabs.at(-1)
        })[event.key];
        if (!target) return;
        event.preventDefault();
        target.click();
    };
}

function focusTab(tab) {
    if (!tab) return;
    tab.focus({preventScroll: true});
    const list = tab.parentElement, inner = list.getBoundingClientRect(), outer = tab.getBoundingClientRect();
    if (outer.left < inner.left) list.scrollLeft += outer.left - inner.left;
    else if (outer.right > inner.right) list.scrollLeft += outer.right - inner.right;
}

const filterControls = ['data-filter-dimension', 'data-filter-query', 'data-tag', 'data-resource-filter', 'data-edit-tag', 'data-clear-filters', 'data-new-custom-tag'];
const filterPanelFor = kind => document.querySelector(`[data-filter-context="${kind}"]`);

function captureFilterPanel() {
    const panel = document.querySelector('[data-filter-context]');
    if (!panel) return null;
    const active = document.activeElement;
    const key = panel.contains(active) ? filterControls.find(key => active.hasAttribute(key)) : null;
    return {
        kind: panel.dataset.filterContext,
        scroll: panel.querySelector('.filter-options').scrollTop,
        tabScroll: panel.querySelector('.filter-tabs').scrollLeft,
        key, value: key ? active.getAttribute(key) : null,
        selection: key === 'data-filter-query' ? {start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection} : null
    };
}

function restoreFilterPanel(state) {
    const panel = state && filterPanelFor(state.kind);
    if (!panel) return;
    panel.querySelector('.filter-options').scrollTop = state.scroll;
    panel.querySelector('.filter-tabs').scrollLeft = state.tabScroll;
    if (!state.key) return;
    const target = [...panel.querySelectorAll(`[${state.key}]`)].find(control => control.getAttribute(state.key) === state.value && !control.disabled);
    if (state.key === 'data-filter-dimension') focusTab(target);
    else restoreSearchFocus(target || panel.querySelector('[data-filter-query]'), state.selection);
}

let mobileFilterDrawer = null, drawerObserver, drawerKind = '', drawerSeen = false, drawerClosing = false;
let filterDrawerMedia;
function filterDrawer() {
    if (mobileFilterDrawer) return mobileFilterDrawer;
    const dialog = document.createElement('dialog');
    dialog.id = 'filter-drawer';
    dialog.className = 'filter-drawer';
    dialog.setAttribute('aria-labelledby', 'filter-drawer-title');
    dialog.innerHTML = `<div class="filter-drawer-scroll"><div class="filter-drawer-sheet">
      <header><h2 id="filter-drawer-title">筛选</h2><button type="button" class="icon-button" data-close-filters autofocus aria-label="关闭筛选">${atlasIcon('close')}</button></header>
      <div data-drawer-content></div>
      <footer><button type="button" data-drawer-reset>重置</button><button type="button" class="primary-button" data-drawer-results>查看歌曲</button></footer>
    </div></div>`;
    const scroll = dialog.querySelector('.filter-drawer-scroll'), sheet = dialog.querySelector('.filter-drawer-sheet');
    drawerObserver = new IntersectionObserver(entries => {
        const ratio = entries.at(-1).intersectionRatio;
        if (ratio > 0.01) drawerSeen = true;
        else if (dialog.open && (drawerSeen || drawerClosing)) dialog.close();
    }, {root: scroll, threshold: [0.01]});
    const closeDrawer = () => {
        if (!dialog.open) return;
        drawerClosing = true;
        if (scroll.scrollLeft >= sheet.offsetWidth - 1) dialog.close();
        else scroll.scrollTo({left: sheet.offsetWidth, behavior: 'auto'});
    };
    dialog.querySelector('[data-close-filters]').onclick = closeDrawer;
    dialog.querySelector('[data-drawer-results]').onclick = closeDrawer;
    dialog.querySelector('[data-drawer-reset]').onclick = () => clearFilters(drawerKind);
    dialog.onclick = event => {
        if (!event.composedPath().includes(sheet)) closeDrawer();
    };
    dialog.addEventListener('cancel', event => {
        if (event.cancelable) { event.preventDefault(); closeDrawer(); }
    });
    dialog.addEventListener('close', () => {
        drawerObserver.unobserve(sheet);
        const kind = drawerKind;
        drawerKind = '';
        drawerSeen = drawerClosing = false;
        const panel = dialog.querySelector('[data-filter-context]'), home = root.querySelector(`[data-filter-home="${kind}"]`);
        if (panel && home && !home.firstElementChild) home.append(panel);
        dialog.querySelector('[data-drawer-content]').replaceChildren();
        const trigger = root.querySelector(`[data-open-filters="${kind}"]`);
        trigger?.setAttribute('aria-expanded', 'false');
        if (filterDrawerMedia.matches && (document.activeElement === document.body || dialog.contains(document.activeElement))) trigger?.focus({preventScroll: true});
    });
    if (!CSS.supports('(animation-timeline: scroll()) and (timeline-scope: --drawer-scroll)')) {
        scroll.addEventListener('scroll', () => {
            dialog.style.setProperty('--drawer-backdrop', Math.max(0, 1 - scroll.scrollLeft / sheet.offsetWidth));
        }, {passive: true});
    }
    filterDrawerMedia = matchMedia('(max-width: 960px)');
    filterDrawerMedia.addEventListener('change', event => { if (!event.matches && dialog.open) dialog.close(); });
    document.body.append(dialog);
    mobileFilterDrawer = dialog;
    return dialog;
}

async function showFilterDrawer(kind) {
    const dialog = filterDrawer(), panel = filterPanelFor(kind);
    if (dialog.open || !panel || !filterDrawerMedia.matches) return;
    drawerKind = kind;
    drawerSeen = drawerClosing = false;
    mountDrawerPanel();
    const scroll = dialog.querySelector('.filter-drawer-scroll'), sheet = dialog.querySelector('.filter-drawer-sheet');
    dialog.showModal();
    root.querySelector(`[data-open-filters="${kind}"]`)?.setAttribute('aria-expanded', 'true');
    if (!CSS.supports('scroll-initial-target: nearest')) {
        scroll.scrollTo({left: sheet.offsetWidth, behavior: 'instant'});
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    if (!dialog.open || drawerKind !== kind || drawerClosing) return;
    scroll.scrollTo({left: 0, behavior: 'auto'});
    // Observe after the start position is set, including when reduced motion skips the slide.
    const original = sheet.getBoundingClientRect();
    if (original.right > 0 && original.left >= -1) drawerSeen = true;
    drawerObserver.observe(sheet);
}

function mountDrawerPanel() {
    if (!drawerKind) return;
    const dialog = mobileFilterDrawer;
    const panel = root.querySelector(`[data-filter-home="${drawerKind}"] [data-filter-context]`) || dialog.querySelector('[data-filter-context]');
    if (!panel || !root.querySelector(`[data-filter-home="${drawerKind}"]`)) {
        if (dialog.open) dialog.close();
        return;
    }
    const host = dialog.querySelector('[data-drawer-content]');
    if (panel.parentElement !== host) host.replaceChildren(panel);
    dialog.querySelector('h2').textContent = drawerKind === 'catalog' ? '曲库筛选' : '任务筛选';
    dialog.querySelector('[data-drawer-results]').textContent = `查看 ${Number(panel.dataset.resultCount).toLocaleString('zh-CN')} 首歌曲`;
    root.querySelector(`[data-open-filters="${drawerKind}"]`)?.setAttribute('aria-expanded', String(dialog.open));
}

function refreshFilterOptions(kind, state) {
    const panel = filterPanelFor(kind);
    if (!panel) return;
    const template = document.createElement('template'), total = Number(panel.dataset.resultCount);
    template.innerHTML = kind === 'catalog' ? catalogFilterPanel(total) : taskFilterPanel(resourceSearchResults());
    const next = template.content.firstElementChild;
    panel.replaceWith(next);
    bindFilterPanel(next);
    restoreFilterPanel(state);
}

function commitFilter(kind, id, checked) {
    if (kind === 'catalog') {
        selected = checked ? [...new Set([...selected, id])] : selected.filter(value => value !== id);
        songPage = 1;
        render();
    } else {
        checked ? resourceSearchTags.add(id) : resourceSearchTags.delete(id);
        resourceSearchPageNumber = 1;
        refreshResourceSongList({resetListScroll: true});
    }
}

function clearFilters(kind) {
    if (kind === 'catalog') {
        selected = [];
        tagQuery = '';
        songPage = 1;
        render();
    } else if (kind === 'tasks') {
        resourceSearchTags.clear();
        resourceTagQuery = '';
        resourceSearchPageNumber = 1;
        refreshResourceSongList({resetListScroll: true});
    }
}

function bindFilterPanel(panel = document.querySelector('[data-filter-context]')) {
    if (!panel) return;
    const kind = panel.dataset.filterContext, tabs = panel.querySelector('.filter-tabs');
    bindTabKeys(tabs);
    tabs.querySelectorAll('[data-filter-dimension]').forEach(button => button.onclick = () => {
        const dimension = button.dataset.filterDimension;
        if (kind === 'catalog') catalogFilterDimensionChosen = true;
        if (activeFilterDimension[kind] === dimension) { focusTab(button); return; }
        activeFilterDimension[kind] = dimension;
        if (kind === 'catalog') tagQuery = ''; else resourceTagQuery = '';
        const state = captureFilterPanel();
        refreshFilterOptions(kind, {...state, scroll: 0, key: 'data-filter-dimension', value: dimension});
    });
    bindImeSearch(panel.querySelector('[data-filter-query]'), (value, selection) => {
        if (kind === 'catalog') tagQuery = value; else resourceTagQuery = value;
        refreshFilterOptions(kind, {...captureFilterPanel(), scroll: 0, key: 'data-filter-query', value: '', selection});
    });
    panel.querySelectorAll('input[data-tag], input[data-resource-filter]').forEach(input => input.onchange = () => {
        commitFilter(kind, input.dataset.tag || input.dataset.resourceFilter, input.checked);
    });
    panel.querySelector('[data-clear-filters]').onclick = () => clearFilters(kind);
    if (kind === 'catalog' && editMode) bindSidebarTagEditing(panel);
}

function bindFilterActions(scope) {
    scope.querySelectorAll('[data-open-filters]').forEach(button => button.onclick = () => void showFilterDrawer(button.dataset.openFilters));
    scope.querySelectorAll('[data-remove-filter]').forEach(button => button.onclick = () => commitFilter(button.dataset.filterKind, button.dataset.removeFilter, false));
    scope.querySelectorAll('[data-clear-filters][data-filter-kind]').forEach(button => button.onclick = () => clearFilters(button.dataset.filterKind));
}

function setSkin(skin) {
    const selectedSkin = window.NicokaraSkin?.set(skin);
    document.querySelectorAll('[data-set-skin], [data-skin-choice]').forEach(button => {
        button.setAttribute('aria-pressed', String((button.dataset.setSkin || button.dataset.skinChoice) === selectedSkin));
    });
}

function bindCardClickSelection() {
    if (batchMode) return;

}
function bind() {
    bindResourcePreferences();
    bindFilterPanel();
    bindFilterActions(root);
    root.querySelectorAll('[data-set-skin]').forEach(button => button.onclick = () => setSkin(button.dataset.setSkin));
    bindCardClickSelection();
    document.querySelector('.topbar')?.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (batchMode && button && !button.disabled && !button.hasAttribute('data-ktv-room')) { exitBatchSelection(); }
    }, {capture:true}); document.querySelectorAll('[data-page]').forEach(x => x.onclick = () => requestEditExit(() => { if (x.dataset.page === 'favorites' && cloud.configured && !currentUser) {
    showUserLogin();
    return;
} page = x.dataset.page; render(); })); document.querySelector('[data-admin-page]')?.addEventListener('click', () => requestEditExit(() => { if(!requireUserLogin())return;page = 'resource-search'; })); document.querySelector('[data-edit-mode]')?.addEventListener('click', () => { if (editMode) requestEditExit(); else
    toggleEditMode(); }); document.querySelector('[data-account]')?.addEventListener('click', () => requestEditExit(showAccount)); document.querySelectorAll('[data-expand]').forEach(x => x.onclick = e => { const fav = e.target.closest('[data-fav]'); if (fav) {
    e.stopPropagation(); void toggleFav(fav.dataset.fav, fav);
    return;
} const id = x.dataset.expand; expanded = expanded.includes(id) ? expanded.filter(y => y !== id) : [...expanded, id]; render(); }); document.querySelectorAll('[data-fav]').forEach(x => { if (!x.closest('[data-expand]'))
    x.onclick = event => { event.stopPropagation(); void toggleFav(x.dataset.fav, x); }; }); document.querySelectorAll('[data-singer-more]').forEach(x => x.onclick = () => { singerExpanded = x.dataset.singerMore === 'true'; singerPage = 1; render(); }); document.querySelectorAll('[data-singer-page]').forEach(x => x.onclick = () => { if (x.disabled)
    return; singerPage = Number(x.dataset.singerPage); render(); }); bindImeSearch(document.getElementById('search'), (value, selection) => { query = value; render(); restoreSearchFocus(document.getElementById('search'), selection); }); const random = document.getElementById('random'); if (random)
    random.onclick = () => { const all = filter().flatMap(r => r.versions.map(v => ({ r, v }))); const pick = all[Math.floor(Math.random() * all.length)]; if (pick) {
        query = pick.r.track.title;
        expanded = [pick.v.version.id];
        render();
    } }; bindCopyButtons(); bindSongEntry(); bindCollectionImport(); bindSourceImport(); bindScheduledTasks(); }

function moveSidebarTag(id,scope,group,beforeId){
 if(!editMode||!Object.hasOwn(sidebarTagGroups,scope)||!group.trim())return;
 const item=tag(id);if(!item||id===beforeId)return;
 const peers=tags.filter(t=>t.id!==id&&tagPlacement(t).scope===scope&&tagPlacement(t).group===group).sort((a,b)=>(a.sidebarOrder??Infinity)-(b.sidebarOrder??Infinity)||compareSidebarTags(a,b));
 const index=peers.findIndex(t=>t.id===beforeId);peers.splice(index<0?peers.length:index,0,item);
 item.sidebarScope=scope;item.sidebarGroup=group;item.category=group;item.userEdited=true;
 peers.forEach((t,i)=>{t.sidebarOrder=i;});
 render();
}
function showTagEditor(id){
 if(!editMode)return;const item=tag(id);if(!item)return;const place=tagPlacement(item);
 const overlay=modal('编辑标签', `
   <label>标签文字<input name="tagName" value="${esc(item.name)}" required maxlength="120"></label>
   <label>分组<select id="tagGroupSelect" name="sidebarGroup" aria-controls="tagNewGroup"></select></label>
   <label id="tagNewGroup" hidden>新分组名称<input name="newGroup" maxlength="120" placeholder="输入新分组名称"></label>
   <label>搜索别名（每行一个）<textarea name="aliases" rows="3">${esc((item.aliases||[]).join('\n'))}</textarea></label>
   <span class="auth-error" role="status"></span>
 `, {form:true, actions:'<button type="button" data-auth-close>取消</button><button type="submit">应用修改</button>'});
 const form=overlay.querySelector('form');
 const groups=[...new Set([place.group,...availableSidebarGroups(place.scope),...tags.filter(t=>tagPlacement(t).scope===place.scope).map(t=>tagPlacement(t).group)])];
 const groupSelect=form.elements.sidebarGroup;
 groupSelect.innerHTML=groups.map((group,index)=>`<option value="${index}" ${group===place.group?'selected':''}>${esc(group)}</option>`).join('')+'<option value="new">＋ 新建分组</option>';
 groupSelect.onchange=()=>{const creating=groupSelect.value==='new';overlay.querySelector('#tagNewGroup').hidden=!creating;form.elements.newGroup.required=creating;if(creating)form.elements.newGroup.focus();};

 form.onsubmit=event=>{event.preventDefault();if(!editMode){overlay.remove();return;}
  const name=form.elements.tagName.value.trim(),group=groupSelect.value==='new'?form.elements.newGroup.value.trim():groups[Number(groupSelect.value)];if(!name||!group){form.querySelector('.auth-error').textContent='请填写标签文字和分组';return;}
  const aliases=[...new Set(form.elements.aliases.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];
  const existing=tags.find(t=>t.id!==id&&!t.mergedInto&&t.id!=='settings-sidebar-groups'&&norm(t.name)===norm(name));
  if(existing){mergeLibraryTag(id,existing.id,aliases);overlay.remove();render();showEditNotice('标签已合并，关联已迁移，保存后生效');return;}
  const changedPlace=place.group!==group;
  item.name=name;item.category=group;item.aliases=[...new Set(form.elements.aliases.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];item.userEdited=true;
  overlay.remove();if(changedPlace)moveSidebarTag(id,place.scope,group);else{item.sidebarScope=place.scope;item.sidebarGroup=group;render();}

 };
}
function clearTagDropHints() {
    document.querySelectorAll('.drag-over, .tag-drop-preview, .tag-group-drop').forEach(element => {
        element.classList.remove('drag-over', 'tag-drop-preview', 'tag-group-drop');
    });
}

function bindSidebarTagEditing(panel) {
    panel.querySelector('.custom-tag-creator').onsubmit = event => {
        event.preventDefault();
        const name = event.currentTarget.querySelector('input').value.trim();
        if (!name) return;
        if (tags.some(item => norm(item.name) === norm(name))) { showEditNotice('该标签已经存在'); return; }
        const created = {id: `custom-${Date.now()}-${tags.length}`, name, scope: 'custom', userEdited: true};
        tags.push(created);
        newCustomTagIds.push(created.id);
        activeFilterDimension.catalog = 'attributes';
        tagQuery = '';
        render();
        const row = [...filterPanelFor('catalog').querySelectorAll('[data-edit-tag]')].find(button => button.dataset.editTag === created.id);
        row?.focus();
    };
    panel.querySelectorAll('[data-delete-tag-group]').forEach(button => button.onclick = () => showDeleteTagGroup(button.dataset.deleteGroupScope, button.dataset.deleteTagGroup));
    panel.querySelectorAll('[data-edit-tag]').forEach(button => button.onclick = () => showTagEditor(button.dataset.editTag));
    panel.querySelectorAll('[data-drag-tag]').forEach(label => {
        label.ondragstart = event => {
            draggedTagId = label.dataset.dragTag;
            event.dataTransfer.setData('text/plain', draggedTagId);
            event.dataTransfer.effectAllowed = 'copyMove';
        };
        label.ondragend = () => { clearTagDropHints(); draggedTagId = ''; };
    });
    const bindDrop = (element, place) => {
        element.ondragover = event => {
            if (!draggedTagId) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            element.classList.add('tag-group-drop');
        };
        element.ondragleave = event => {
            if (!element.contains(event.relatedTarget)) element.classList.remove('tag-group-drop');
        };
        element.ondrop = event => {
            if (!draggedTagId) return;
            event.preventDefault();
            const id = event.dataTransfer.getData('text/plain') || draggedTagId;
            draggedTagId = '';
            clearTagDropHints();
            const {scope, group} = place();
            if (!group) return;
            const target = event.target.closest('.filter-row')?.querySelector('[data-tag]');
            const dimension = filterDimension(scope, group);
            if (dimension !== activeFilterDimension.catalog) {
                activeFilterDimension.catalog = dimension;
                tagQuery = '';
            }
            moveSidebarTag(id, scope, group, target?.dataset.tag);
        };
    };
    panel.querySelectorAll('[data-sidebar-group]').forEach(section => bindDrop(section, () => ({scope: section.dataset.sidebarScope, group: section.dataset.sidebarGroup})));
    panel.querySelectorAll('[data-filter-dimension]').forEach(tab => bindDrop(tab, () => {
        const dimension = tab.dataset.filterDimension;
        const scope = {attributes: 'shared', uploaders: 'resource'}[dimension] || 'song';
        const group = availableSidebarGroups(scope).find(name => filterDimension(scope, name) === dimension);
        return {scope, group};
    }));
}

function showDeleteTagGroup(scope,group){
 if(!editMode)return;
 const members=tags.filter(t=>t.id!=='settings-sidebar-groups'&&tagPlacement(t).scope===scope&&tagPlacement(t).group===group);
 const destinations=[...new Set([...availableSidebarGroups(scope),...tags.filter(t=>t.id!=='settings-sidebar-groups'&&tagPlacement(t).scope===scope).map(t=>tagPlacement(t).group),'其他标签'])].filter(name=>name!==group&&!deletedSidebarGroups(scope).includes(name));
 const overlay=modal('删除分组', `
   <p>删除「${esc(group)}」，保留其中的 ${members.length} 个标签及其关联。保存后生效。</p>
   ${members.length?`<label>标签移至<select name="destination">${destinations.map((name,i)=>`<option value="${i}">${esc(name)}</option>`).join('')}</select></label>`:''}
 `, {form:true, initialFocus:'[data-cancel-group-delete]', actions:'<button type="button" data-auth-close data-cancel-group-delete>取消</button><button type="submit">删除分组</button>'});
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
function openInlineEditor(button, markup, save) {
    const row = button.closest('.track-card'), current = root.querySelector('[data-inline-editor]');
    const alreadyOpen = button.getAttribute('aria-expanded') === 'true';
    current?.remove();
    root.querySelectorAll('[data-inline-tag], [data-edit-song-name]').forEach(trigger => trigger.setAttribute('aria-expanded', 'false'));
    if (alreadyOpen) return;
    const form = document.createElement('form');
    form.className = 'inline-editor';
    form.dataset.inlineEditor = '';
    form.innerHTML = markup + '<div class="inline-editor-actions"><span class="auth-error" role="status"></span><button type="button" data-close-inline>取消</button><button type="submit" class="primary-button">应用</button></div>';
    button.setAttribute('aria-expanded', 'true');
    row.querySelector('.track-head').after(form);
    const close = () => {
        form.remove();
        button.setAttribute('aria-expanded', 'false');
        button.focus({preventScroll: true});
    };
    form.querySelector('[data-close-inline]').onclick = close;
    form.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); close(); } };
    form.onsubmit = event => {
        event.preventDefault();
        if (!editMode || !save(form)) return;
        const trackId = row.dataset.trackId, selector = button.hasAttribute('data-inline-tag') ? '[data-inline-tag]' : '[data-edit-song-name]';
        render();
        [...root.querySelectorAll(selector)].find(control => control.getAttribute(selector.slice(1, -1)) === trackId)?.focus({preventScroll: true});
    };
    form.querySelector('input, select')?.focus();
}
function bindSongNameEditing() {
    if (!editMode) return;
    root.querySelectorAll('[data-edit-song-name]').forEach(button => button.onclick = () => showSongNameEditor(button));
    root.querySelectorAll('[data-inline-tag]').forEach(button => button.onclick = () => {
        const id = button.dataset.inlineTag, track = tracks.find(item => item.id === id);
        if (!track) return;
        const assigned = new Set(relatedTagIds(track));
        const options = tags.filter(item => item.id !== 'settings-sidebar-groups' && !item.mergedInto &&
            !item.id.startsWith('performer-') && !item.id.startsWith('uploader-') && item.scope !== 'video' && !assigned.has(item.id))
            .sort((a,b) => a.name.localeCompare(b.name));
        openInlineEditor(button, `<label>添加标签<select name="tagId" required><option value="">选择标签</option>${options.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}</select></label>`, form => {
            applyTag(id, form.elements.tagId.value);
            return true;
        });
    });
}
function showSongNameEditor(button) {
    const id = button.dataset.editSongName, track = tracks.find(item => item.id === id);
    if (!track) return;
    const songVersions = versions.filter(version => version.trackId === id);
    const performerIds = [...new Set(songVersions.flatMap(version => version.tagIds || []))]
        .filter(tagId => tagId.startsWith('performer-') && tagId !== 'performer-unadded' && tag(tagId));
    const freeVersions = songVersions.filter(version => !(version.tagIds || []).some(tagId => performerIds.includes(tagId)));
    const fields = `<div class="inline-editor-fields"><label>歌名<input name="songTitle" value="${esc(track.title)}" required maxlength="300"></label>
        ${performerIds.map((tagId,i) => `<label>歌手 / 乐队<input name="performer${i}" value="${esc(tag(tagId).name)}" required maxlength="120"></label>`).join('')}
        ${freeVersions.map((version,i) => `<label>歌手${freeVersions.length > 1 ? '（版本 ' + (i + 1) + '）' : ''}<input name="version${i}" value="${esc(version.displayName || '')}" maxlength="300"></label>`).join('')}</div>
        ${performerIds.length ? '<label class="sync-related-option"><input type="checkbox" name="syncRelated">同步修改其他使用同一歌手标签的歌曲</label>' : ''}`;
    openInlineEditor(button, fields, form => {
        const performers = performerIds.map((tagId,i) => ({id: tagId, name: form.elements['performer' + i].value}));
        const displays = freeVersions.map((version,i) => ({id: version.id, name: form.elements['version' + i].value}));
        const saved = applySongNameChanges(id, form.elements.songTitle.value, performers, displays, !!form.elements.syncRelated?.checked);
        if (!saved) form.querySelector('.auth-error').textContent = '请填写歌名和歌手名称';
        return saved;
    });
}
