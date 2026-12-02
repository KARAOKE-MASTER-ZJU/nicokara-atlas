const resourceSearchSelection=new Set(),resourceTaskVideoSelection=new Set(),resourceTaskExpanded=new Set(),resourceSearchTags=new Set();
let resourceSearchQuery='',resourceSearchPageNumber=1,resourceSearchOnlySelected=false,resourceTagQuery='';
function taskTrackVideos(trackId){
 const versions=versionsByTrack.get(trackId)||[];
 return versions.flatMap(version=>typeof videosByVersion==='undefined'?[]:videosByVersion.get(version.id)||[]);
}
function taskSelectedVideoIds(){
 const ids=new Set(resourceTaskVideoSelection);
 for(const id of resourceSearchSelection)for(const video of taskTrackVideos(id))ids.add(video.id);
 return [...ids];
}
function taskSelectedTrackIds(){
 const ids=new Set(resourceSearchSelection);
 for(const track of tracks)if(taskTrackVideos(track.id).some(v=>resourceTaskVideoSelection.has(v.id)))ids.add(track.id);
 return [...ids];
}
function taskSelectionSummary(){return `已选 ${resourceSearchSelection.size} 首歌曲 · ${taskSelectedVideoIds().length} 个资源`;}
function toggleTaskVideo(id,checked){
 const track=tracks.find(t=>taskTrackVideos(t.id).some(v=>v.id===id));
 if(track&&resourceSearchSelection.has(track.id)){
  resourceSearchSelection.delete(track.id);
  taskTrackVideos(track.id).forEach(v=>resourceTaskVideoSelection.add(v.id));
 }
 checked?resourceTaskVideoSelection.add(id):resourceTaskVideoSelection.delete(id);
}
function taskSongMarkup(track){
 const resources=taskTrackVideos(track.id),expanded=resourceTaskExpanded.has(track.id),selected=resourceSearchSelection.has(track.id),performers=singerDisplay(versionsByTrack.get(track.id)||[],track);
 return `<article class="task-song"><div class="task-song-heading">
  <label class="resource-song-row"><input type="checkbox" data-resource-track="${esc(track.id)}" ${selected?'checked':''}><span><strong>${esc(track.title)}</strong>${songMetaMarkup(track,performers)||'<small>歌手待确认</small>'}</span></label>
  <span class="resource-count">${resources.length} 个资源</span>
  <button type="button" data-task-expand="${esc(track.id)}" aria-expanded="${expanded}" aria-label="${expanded?'收起':'展开'} ${esc(track.title)} 的资源" ${resources.length?'':'disabled'}>${expanded?'收起资源':'查看资源'}</button>
 </div>${expanded?`<div class="task-video-list" id="task-videos-${esc(track.id)}">${resources.map(v=>`<label class="task-video-row"><input type="checkbox" data-task-video="${esc(v.id)}" ${selected||resourceTaskVideoSelection.has(v.id)?'checked':''}><span><strong>${esc(v.title)}</strong><small>${esc(v.uploader||'UP 主未知')}${v.duration?' · '+esc(v.duration):''}${typeof resourceUnavailable==='function'&&resourceUnavailable(v)?' · 资源不可用':''}</small></span><a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer" aria-label="打开资源：${esc(v.title)}">查看</a></label>`).join('')}</div>`:''}</article>`;
}
function taskFilterTags(){
 return tags.filter(label=>{
  if(label.id==='settings-sidebar-groups'||label.mergedInto)return false;
  const {scope,group}=tagPlacement(label);
  return scope==='song'||filterDimension(scope,group)==='uploaders';
 });
}
function resourceSearchResults(chosen = taskFilterTags().filter(label => resourceSearchTags.has(label.id)).map(label => label.id)) {
 const selected=resourceSearchOnlySelected?new Set(taskSelectedTrackIds()):null;
 return filterSongEntries(chosen,resourceSearchQuery,{includeVersionless:true}).filter(({track})=>!selected||selected.has(track.id));
}
function resourceSearchMatches(){return resourceSearchResults().map(({track})=>track);}
function resourceFilterCounts(results = resourceSearchResults()){
 const counts={songs:new Map(),resources:new Map()},definitions=new Map(taskFilterTags().map(t=>[t.id,t]));
 const add=(ids,values,scope)=>{for(const id of values||[]){const tag=definitions.get(id);if(tag&&(tag.scope===scope||tag.scope==='custom'))ids.add(id);}};
 for(const {track,versions} of results){
  const songIds=new Set();add(songIds,track.tagIds,'track');
  for(const {version,videos} of versions){
   add(songIds,version.tagIds,'songVersion');
   for(const video of videos){
    add(songIds,video.tagIds,'video');
    if(resourceUnavailable(video))continue;
    const ids=new Set();add(ids,track.tagIds,'track');add(ids,version.tagIds,'songVersion');add(ids,video.tagIds,'video');
    for(const id of ids)counts.resources.set(id,(counts.resources.get(id)||0)+1);
   }
  }
  for(const id of songIds)counts.songs.set(id,(counts.songs.get(id)||0)+1);
 }
 return counts;
}
function taskFilterPanel(results) {
    const chosen = [...resourceSearchTags], facets = excludeCurrentAlternatives(chosen, activeFilterDimension.tasks);
    const counts = resourceFilterCounts(facets.length === chosen.length ? results : resourceSearchResults(facets));
    return filterPanelMarkup('tasks', taskFilterTags(), resourceSearchTags, resourceTagQuery,
        id => counts.songs.get(id) || 0, id => counts.resources.get(id) || 0, results.length);
}

function resourceWorkspaceMarkup() {
    const results = resourceSearchResults(), pages = Math.max(1, Math.ceil(results.length / 30));
    resourceSearchPageNumber = Math.min(resourceSearchPageNumber, pages);
    const shown = results.slice((resourceSearchPageNumber - 1) * 30, resourceSearchPageNumber * 30);
    const active = resourceSearchJob && ['queued', 'running', 'paused'].includes(resourceSearchJob.status);
    const selectedIds = [...resourceSearchTags].filter(id => tag(id));
    return `<div class="resource-workspace">
      <div class="filter-sidebar" data-filter-home="tasks">${taskFilterPanel(results)}</div>
      <section class="resource-song-panel" aria-label="任务曲目">
        <div class="resource-selection-bar">
          <div class="resource-selection-summary">
            <strong>${taskSelectionSummary()}</strong>
            <button type="button" class="text-button" data-resource-select-all>全选结果</button>
            <button type="button" class="text-button" data-resource-clear>清空选择</button>
          </div>
          <div class="task-action-buttons">
            <button type="button" data-task-manual-add ${canManuallyAddResources() && !manualResourceSubmitting ? '' : 'disabled'} title="选中一首歌曲后可手动添加">手动添加</button>
            <button type="button" class="primary-button" data-resource-start ${resourceSearchSubmitting || !taskSelectedTrackIds().length ? 'disabled' : ''}>${resourceSearchSubmitting ? '正在提交…' : active ? '加入队列' : '查找资源'}</button>
            <button type="button" data-task-check ${!taskSelectedVideoIds().length || (typeof resourceCheckSubmitting !== 'undefined' && resourceCheckSubmitting) ? 'disabled' : ''}>${typeof resourceCheckSubmitting !== 'undefined' && resourceCheckSubmitting ? '正在提交…' : '检查资源'}</button>
            <button type="button" data-task-vocal ${!taskSelectedVideoIds().length || (typeof vocalSubmitting !== 'undefined' && vocalSubmitting) ? 'disabled' : ''}>${typeof vocalSubmitting !== 'undefined' && vocalSubmitting ? '正在提交…' : '标注人声'}</button>
          </div>
        </div>
        <div class="resource-toolbar">
          ${filterTrigger('tasks', selectedIds.length)}
          <label class="search-box"><input type="search" data-resource-search-query autocomplete="off" aria-label="搜索歌名或资源标题" placeholder="搜索歌名或资源标题" value="${esc(resourceSearchQuery)}"></label>
          <label class="resource-selected-toggle"><input type="checkbox" data-resource-only-selected ${resourceSearchOnlySelected ? 'checked' : ''}>只看已选</label>
        </div>
        ${activeFilterChips('tasks', selectedIds)}
        ${manualResourceForm()}
        <div class="resource-list-heading">${results.length.toLocaleString('zh-CN')} 首歌曲</div>
        <div class="resource-song-list">${shown.map(({track}) => taskSongMarkup(track)).join('') || '<p class="empty">没有匹配的歌曲</p>'}</div>
        <div class="resource-pagination" ${pages > 1 ? '' : 'hidden'}><span>${resourceSearchPageNumber} / ${pages} 页</span><button type="button" data-resource-page="${resourceSearchPageNumber - 1}" ${resourceSearchPageNumber === 1 ? 'disabled' : ''}>上一页</button><button type="button" data-resource-page="${resourceSearchPageNumber + 1}" ${resourceSearchPageNumber === pages ? 'disabled' : ''}>下一页</button></div>
      </section>
    </div>`;
}

const taskTabs = [['resources', '资源操作'], ['add', '添加歌曲'], ['import', '链接导入与待核对'], ['schedules', '定时任务与订阅']];
let activeTaskTab = 'resources';
function taskTabPanel(key, content, id = '') {
    return `<section class="task-tab-panel" role="tabpanel" aria-labelledby="task-tab-${key}" ${id ? `id="${id}"` : ''} ${activeTaskTab === key ? '' : 'hidden'}>${content}</section>`;
}
function resourceSearchPage() {
    return `<main class="resource-search-page">
      <header class="resource-page-heading"><h1>任务中心</h1><span class="entry-library-total">曲库共 ${tracks.length.toLocaleString('zh-CN')} 首 · ${videos.length.toLocaleString('zh-CN')} 个资源</span></header>
      <div class="task-page-nav tablist" role="tablist" aria-label="任务分区">
        ${taskTabs.map(([key, label]) => `<button type="button" role="tab" id="task-tab-${key}" data-task-tab="${key}" aria-selected="${activeTaskTab === key}" tabindex="${activeTaskTab === key ? 0 : -1}">${label}${key === 'import' ? '<span id="task-review-count" class="task-review-count" aria-hidden="true" hidden></span>' : ''}</button>`).join('')}
      </div>
      ${taskTabPanel('resources', `<div class="task-progress-area" aria-label="任务进度"><section class="entry-task-section" data-resource-job-host></section>${vocalProgressPanel()}${resourceCheckProgressPanel()}</div>${resourceWorkspaceMarkup()}`, 'task-resources')}
      ${taskTabPanel('add', admin())}
      ${taskTabPanel('import', sourceImportPanel() + importReviewPanel())}
      ${taskTabPanel('schedules', scheduledTasksPanel())}
    </main>`;
}

function bindTaskTabs() {
    const tablist = root.querySelector('.task-page-nav');
    if (!tablist) return;
    bindTabKeys(tablist);
    tablist.querySelectorAll('[data-task-tab]').forEach(button => button.onclick = () => {
        activeTaskTab = button.dataset.taskTab;
        tablist.querySelectorAll('[role="tab"]').forEach(tab => {
            tab.setAttribute('aria-selected', String(tab === button));
            tab.tabIndex = tab === button ? 0 : -1;
        });
        root.querySelectorAll('.task-tab-panel').forEach(panel => panel.hidden = panel.getAttribute('aria-labelledby') !== button.id);
        focusTab(button);
    });
}

function bindResourceSearch() {
    const workspace = root.querySelector('.resource-workspace');
    if (!workspace) return;
    bindImeSearch(workspace.querySelector('[data-resource-search-query]'), (value, selection) => {
        resourceSearchQuery = value;
        resourceSearchPageNumber = 1;
        refreshResourceSongList({resetListScroll: true});
        restoreSearchFocus(root.querySelector('[data-resource-search-query]'), selection);
    });
    workspace.querySelector('[data-resource-select-all]').onclick = () => {
        resourceSearchMatches().forEach(track => resourceSearchSelection.add(track.id));
        refreshResourceSelection();
    };
    workspace.querySelector('[data-resource-clear]').onclick = () => {
        resourceSearchSelection.clear();
        resourceTaskVideoSelection.clear();
        refreshResourceSelection();
    };
    workspace.querySelector('[data-resource-only-selected]').onchange = event => {
        resourceSearchOnlySelected = event.target.checked;
        resourceSearchPageNumber = 1;
        refreshResourceSongList({resetListScroll: true});
    };
    workspace.querySelectorAll('[data-resource-page]').forEach(button => button.onclick = () => {
        resourceSearchPageNumber = Number(button.dataset.resourcePage);
        refreshResourceSongList({resetListScroll: true});
    });
    workspace.querySelectorAll('[data-resource-track]').forEach(input => input.onchange = () => {
        input.checked ? resourceSearchSelection.add(input.dataset.resourceTrack) : resourceSearchSelection.delete(input.dataset.resourceTrack);
        refreshResourceSelection();
    });
    bindManualResourceImport();
    workspace.querySelector('[data-resource-start]').onclick = () => researchSelectedTracks(taskSelectedTrackIds());
    workspace.querySelector('[data-task-check]').onclick = () => startSelectedResourceCheck(taskSelectedVideoIds());
    workspace.querySelector('[data-task-vocal]').onclick = () => startSelectedVocalJob(taskSelectedVideoIds());
    workspace.querySelectorAll('[data-task-expand]').forEach(button => button.onclick = () => {
        const id = button.dataset.taskExpand;
        resourceTaskExpanded.has(id) ? resourceTaskExpanded.delete(id) : resourceTaskExpanded.add(id);
        refreshResourceSongList();
    });
    workspace.querySelectorAll('[data-task-video]').forEach(input => input.onchange = () => {
        toggleTaskVideo(input.dataset.taskVideo, input.checked);
        refreshResourceSelection();
    });
}

function refreshResourceSelection({selectionChanged=true}={}) {
 if(resourceSearchOnlySelected&&selectionChanged){refreshResourceSongList();return;}
 document.querySelectorAll('[data-resource-track]').forEach(input=>{
  input.checked=resourceSearchSelection.has(input.dataset.resourceTrack);
  input.closest('.resource-song-row').classList.toggle('is-selected',input.checked);
 });
 const count=document.querySelector('.resource-selection-bar strong');
 if(count)count.textContent=taskSelectionSummary();
 const start=document.querySelector('[data-resource-start]');
 if(start){start.disabled=resourceSearchSubmitting||!taskSelectedTrackIds().length;start.textContent=resourceSearchSubmitting?'正在提交…':typeof resourceSearchJob!=='undefined'&&resourceSearchJob&&['queued','running','paused'].includes(resourceSearchJob.status)?'加入队列':'查找资源';}
 const manual=document.querySelector('[data-task-manual-add]');if(manual)manual.disabled=!canManuallyAddResources()||manualResourceSubmitting;
 const selectedVideos=new Set(taskSelectedVideoIds());
 document.querySelectorAll('[data-task-video]').forEach(input=>input.checked=selectedVideos.has(input.dataset.taskVideo));
 const check=document.querySelector('[data-task-check]'),vocal=document.querySelector('[data-task-vocal]');
 if(check){check.disabled=(typeof resourceCheckSubmitting!=='undefined'&&resourceCheckSubmitting)||!selectedVideos.size;check.textContent=typeof resourceCheckSubmitting!=='undefined'&&resourceCheckSubmitting?'正在提交…':'检查资源';}
 if(vocal){vocal.disabled=(typeof vocalSubmitting!=='undefined'&&vocalSubmitting)||!selectedVideos.size;vocal.textContent=typeof vocalSubmitting!=='undefined'&&vocalSubmitting?'正在提交…':'标注人声';}
}

function refreshResourceSongList({resetListScroll = false} = {}) {
    const workspace = root.querySelector('.resource-workspace');
    if (!workspace) return;
    const filterState = captureFilterPanel(), active = document.activeElement;
    const controls = ['data-resource-track', 'data-task-video', 'data-task-expand', 'data-resource-only-selected', 'data-resource-page'];
    const key = workspace.contains(active) && controls.find(name => active.hasAttribute(name));
    const top = workspace.querySelector('.resource-song-list').scrollTop;
    const template = document.createElement('template');
    template.innerHTML = resourceWorkspaceMarkup();
    const next = template.content.firstElementChild;
    workspace.replaceWith(next);
    mountDrawerPanel();
    bindFilterPanel();
    bindFilterActions(next);
    bindResourceSearch();
    if (!resetListScroll) next.querySelector('.resource-song-list').scrollTop = top;
    if (key) [...next.querySelectorAll(`[${key}]`)].find(control => control.getAttribute(key) === active.getAttribute(key))?.focus({preventScroll: true});
    restoreFilterPanel(filterState);
}
