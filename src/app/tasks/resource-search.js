const resourceSearchSelection=new Set(),resourceTaskVideoSelection=new Set(),resourceTaskExpanded=new Set(),resourceSearchTags=new Set(),resourceFilterPages=new Map();
let resourceSearchQuery='',resourceSearchPageNumber=1,resourceSearchOnlySelected=false,resourceTagQuery='',resourceFiltersCollapsed=!!globalThis.matchMedia?.('(max-width: 700px)').matches;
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
 return `<article class="task-song"><div class="task-song-heading"><label class="resource-song-row ${selected?'is-selected':''}"><input type="checkbox" data-resource-track="${esc(track.id)}" ${selected?'checked':''}><span><strong>${esc(track.title)}</strong><small title="${esc(performers.full)}">${esc(performers.short||'歌手待确认')}</small></span></label><button type="button" data-task-expand="${esc(track.id)}" aria-expanded="${expanded}" aria-controls="task-videos-${esc(track.id)}" ${resources.length?'':'disabled'}>${expanded?'收起':'展开'} ${resources.length} 个资源</button></div>${expanded?`<div class="task-video-list" id="task-videos-${esc(track.id)}">${resources.map(v=>`<label class="task-video-row"><input type="checkbox" data-task-video="${esc(v.id)}" ${selected||resourceTaskVideoSelection.has(v.id)?'checked':''}><span><strong>${esc(v.title)}</strong><small>${esc(v.uploader||'UP 主未知')}${v.duration?' · '+esc(v.duration):''}${typeof resourceUnavailable==='function'&&resourceUnavailable(v)?' · 资源不可用':''}</small></span><a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer" aria-label="打开资源：${esc(v.title)}">查看</a></label>`).join('')}</div>`:''}</article>`;
}
function resourceSongTags(){return tags.filter(t=>t.id!=='settings-sidebar-groups'&&!t.mergedInto&&tagPlacement(t).scope==='song');}
function resourceSearchResults(){
 const chosen=resourceSongTags().filter(t=>resourceSearchTags.has(t.id)).map(t=>t.id);
 const selected=resourceSearchOnlySelected?new Set(taskSelectedTrackIds()):null;
 return filterSongEntries(chosen,resourceSearchQuery,{includeVersionless:true}).filter(({track})=>!selected||selected.has(track.id));
}
function resourceSearchMatches(){return resourceSearchResults().map(({track})=>track);}
function resourceFilterCounts(){
 const counts={songs:new Map(),resources:new Map()},definitions=new Map(resourceSongTags().map(t=>[t.id,t]));
 const add=(ids,values,scope)=>{for(const id of values||[]){const tag=definitions.get(id);if(tag&&(tag.scope===scope||tag.scope==='custom'))ids.add(id);}};
 for(const {track,versions} of resourceSearchResults()){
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
function resourceTagChip(label, remove = false, counts) {
 if(!remove&&!counts)counts=resourceFilterCounts();
 return '<button type="button" class="tag '+(resourceSearchTags.has(label.id)?'selected':'')+'" data-resource-filter="'+esc(label.id)+'" aria-pressed="'+resourceSearchTags.has(label.id)+'" title="'+esc(label.name)+'"><span>'+esc(label.name)+'</span>'+(remove?'<span>×</span>':'<small title="歌曲数量 / 可用资源数量">'+(counts.songs.get(label.id)||0)+' / '+(counts.resources.get(label.id)||0)+'</small>')+'</button>';
}
function resourceSearchFilters(){
 const terms=searchTerms(resourceTagQuery),labels=resourceSongTags(),counts=resourceFilterCounts();
 const groups=[...new Set([...availableSidebarGroups('song'),...labels.map(t=>tagPlacement(t).group)])];
 return groups.map(name=>{
  const list=labels.filter(t=>tagPlacement(t).group===name).filter(t=>resourceSearchTags.has(t.id)||(counts.songs.get(t.id)||0)>0).filter(t=>matchesSearchFields([t.name,...(t.aliases||[])],terms)).sort((a,b)=>(counts.songs.get(b.id)||0)-(counts.songs.get(a.id)||0)||a.name.localeCompare(b.name));
  if(!list.length)return '';
  const pages=Math.ceil(list.length/10),current=Math.max(1,Math.min(resourceFilterPages.get(name)||1,pages));
  resourceFilterPages.set(name,current);
  return '<section data-label-group="'+esc(name)+'"><h3>'+esc(name)+'<span>'+list.length+'</span></h3><div>'+list.slice((current-1)*10,current*10).map(t=>resourceTagChip(t,false,counts)).join('')+'</div>'+tagPageControls(name,current,pages,'data-resource-filter-page')+'</section>';
 }).join('');
}
function resourceSearchPage(){
 const matches=resourceSearchMatches(),pages=Math.max(1,Math.ceil(matches.length/30));resourceSearchPageNumber=Math.min(resourceSearchPageNumber,pages);
 const shown=matches.slice((resourceSearchPageNumber-1)*30,resourceSearchPageNumber*30),active=resourceSearchJob&&['queued','running','paused'].includes(resourceSearchJob.status);
 return `<main class="resource-search-page"><header class="resource-page-heading"><div><h1>任务</h1><p>查找资源、整理曲库，或设置自动更新。</p></div><span class="entry-library-total">曲库共 ${tracks.length.toLocaleString()} 首</span></header><nav class="task-page-nav" aria-label="任务分区"><a href="#task-resources">资源操作</a><a href="#task-add-song">添加歌曲</a><a href="#task-import">链接导入</a><a href="#task-schedules">定时任务</a></nav><div class="task-progress-area" aria-label="任务进度"><section class="entry-task-section" data-resource-job-host></section>${vocalProgressPanel()}${resourceCheckProgressPanel()}</div><section class="task-section" id="task-resources"><section class="resource-finder-heading"><div><h2>资源操作</h2><p>选择歌曲或资源，查找、检查或标注人声。</p></div></section><div class="resource-workspace ${resourceFiltersCollapsed?'filters-collapsed':''}"><div class="filter-sidebar"><button type="button" class="filter-toggle" data-resource-filter-toggle aria-expanded="${!resourceFiltersCollapsed}" aria-controls="resource-filter-panel">${resourceFiltersCollapsed?'展开筛选':'收起筛选'}</button><aside id="resource-filter-panel" class="filter-panel" ${resourceFiltersCollapsed?'hidden':''}><div class="panel-title"><span>歌曲标签</span><button type="button" data-resource-reset-filters>清空</button></div><p class="tag-scope-description">选择标签，缩小歌曲范围。</p>${resourceSearchTags.size?`<div class="selected-box"><div>${[...resourceSearchTags].map(id=>resourceSongTags().find(t=>t.id===id)).filter(Boolean).map(t=>resourceTagChip(t,true)).join('')}</div></div>`:''}<div class="tag-search"><input data-resource-tag-query autocomplete="off" value="${esc(resourceTagQuery)}" placeholder="搜索标签" aria-label="搜索标签"></div><div class="tag-groups">${resourceSearchFilters()}</div></aside></div><section class="resource-song-panel"><div class="resource-toolbar"><div class="search-box"><input data-resource-search-query autocomplete="off" aria-label="搜索歌名或资源标题" placeholder="搜索歌名或资源标题" value="${esc(resourceSearchQuery)}"></div><label class="resource-selected-toggle"><input type="checkbox" data-resource-only-selected ${resourceSearchOnlySelected?'checked':''}>只看已选</label></div><div class="resource-list-heading"><h2>歌曲 <span>${matches.length}</span></h2><button type="button" data-resource-select-all>全选结果</button><button type="button" data-resource-clear>清空选择</button></div><div class="resource-song-list">${shown.map(taskSongMarkup).join('')||'<div class="resource-empty"><strong>没有匹配的歌曲</strong><p>尝试调整搜索内容或标签筛选。</p></div>'}</div><div class="resource-pagination" ${pages>1?'':'hidden'}><span>${resourceSearchPageNumber} / ${pages} 页</span><button type="button" data-resource-page="${resourceSearchPageNumber-1}" ${resourceSearchPageNumber===1?'disabled':''}>上一页</button><button type="button" data-resource-page="${resourceSearchPageNumber+1}" ${resourceSearchPageNumber===pages?'disabled':''}>下一页</button></div><footer class="resource-selection-bar"><div><strong>${taskSelectionSummary()}</strong><small>选中歌曲包含全部资源，选择跨页保留。</small></div><div class="task-action-buttons"><button type="button" class="resource-start-button" data-task-manual-add ${canManuallyAddResources()&&!manualResourceSubmitting?'':'disabled'} title="只选中一首歌曲时可手动添加">手动添加资源</button><button type="button" class="resource-start-button" data-resource-start ${resourceSearchSubmitting||!taskSelectedTrackIds().length?'disabled':''}>${resourceSearchSubmitting?'正在提交…':active?'加入队列':'查找资源'}</button><button type="button" class="resource-start-button" data-task-check ${!taskSelectedVideoIds().length||(typeof resourceCheckSubmitting!=='undefined'&&resourceCheckSubmitting)?'disabled':''}>${typeof resourceCheckSubmitting!=='undefined'&&resourceCheckSubmitting?'正在提交…':'检查资源'}</button><button type="button" class="resource-start-button" data-task-vocal ${!taskSelectedVideoIds().length||(typeof vocalSubmitting!=='undefined'&&vocalSubmitting)?'disabled':''}>${typeof vocalSubmitting!=='undefined'&&vocalSubmitting?'正在提交…':'标注 Vocal'}</button></div></footer>${manualResourceForm()}</section></div></section><div class="entry-methods">${admin()}${sourceImportPanel()}</div>${importReviewPanel()}${scheduledTasksPanel()}</main>`;
}
function bindResourceSearch(){
 if(page!=='resource-search'&&page!=='admin')return;
 document.querySelector('[data-resource-filter-toggle]').onclick=()=>{resourceFiltersCollapsed=!resourceFiltersCollapsed;refreshResourceSongList();};
 bindImeSearch(document.querySelector('[data-resource-tag-query]'),(value,selection)=>{resourceTagQuery=value;resourceFilterPages.clear();refreshResourceSongList();restoreSearchFocus(document.querySelector('[data-resource-tag-query]'),selection);});
 document.querySelectorAll('[data-resource-filter-page]').forEach(button=>button.onclick=()=>{const name=button.dataset.resourceFilterPage,position=window.scrollY;resourceFilterPages.set(name,Number(button.dataset.targetPage));refreshResourceSongList();revealTagGroup(name,'#resource-filter-panel',position);});

 bindImeSearch(document.querySelector('[data-resource-search-query]'),(value,selection)=>{resourceSearchQuery=value;resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});restoreSearchFocus(document.querySelector('[data-resource-search-query]'),selection);});
 document.querySelector('[data-resource-select-all]').onclick=()=>{resourceSearchMatches().forEach(t=>resourceSearchSelection.add(t.id));refreshResourceSelection();};
 document.querySelector('[data-resource-clear]').onclick=()=>{resourceSearchSelection.clear();resourceTaskVideoSelection.clear();refreshResourceSelection();};
 document.querySelector('[data-resource-reset-filters]').onclick=()=>{resourceSearchTags.clear();resourceTagQuery='';resourceFilterPages.clear();resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});};
 document.querySelector('[data-resource-only-selected]').onchange=e=>{resourceSearchOnlySelected=e.target.checked;resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});};
 document.querySelectorAll('[data-resource-filter]').forEach(el=>el.onclick=()=>{const id=el.dataset.resourceFilter;resourceSearchTags.has(id)?resourceSearchTags.delete(id):resourceSearchTags.add(id);resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});});
 document.querySelectorAll('[data-resource-page]').forEach(el=>el.onclick=()=>{resourceSearchPageNumber=Number(el.dataset.resourcePage);refreshResourceSongList({resetListScroll:true});});
 document.querySelectorAll('[data-resource-track]').forEach(el=>el.onchange=()=>{el.checked?resourceSearchSelection.add(el.dataset.resourceTrack):resourceSearchSelection.delete(el.dataset.resourceTrack);refreshResourceSelection();});
 bindManualResourceImport();
 document.querySelector('[data-resource-start]').onclick=()=>researchSelectedTracks(taskSelectedTrackIds());
 document.querySelector('[data-task-check]').onclick=()=>startSelectedResourceCheck(taskSelectedVideoIds());
 document.querySelector('[data-task-vocal]').onclick=()=>startSelectedVocalJob(taskSelectedVideoIds());
 document.querySelectorAll('[data-task-expand]').forEach(button=>button.onclick=()=>{const id=button.dataset.taskExpand;resourceTaskExpanded.has(id)?resourceTaskExpanded.delete(id):resourceTaskExpanded.add(id);refreshResourceSongList();});
 document.querySelectorAll('[data-task-video]').forEach(input=>input.onchange=()=>{toggleTaskVideo(input.dataset.taskVideo,input.checked);refreshResourceSelection();});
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
 if(vocal){vocal.disabled=(typeof vocalSubmitting!=='undefined'&&vocalSubmitting)||!selectedVideos.size;vocal.textContent=typeof vocalSubmitting!=='undefined'&&vocalSubmitting?'正在提交…':'标注 Vocal';}
}

function refreshResourceSongList({resetListScroll=false}={}) {
 const workspace = document.querySelector('.resource-workspace');
 if (!workspace) return;
 const positions=['.resource-song-list','#resource-filter-panel'].map(selector=>({selector,top:workspace.querySelector(selector)?.scrollTop||0,left:workspace.querySelector(selector)?.scrollLeft||0}));
 const focused=document.activeElement?.dataset;const focusedTrack=focused?.resourceTrack,focusedVideo=focused?.taskVideo,focusedExpand=focused?.taskExpand;
 const x=window.scrollX,y=window.scrollY;
 const template = document.createElement('template');
 template.innerHTML = resourceSearchPage();
 workspace.replaceWith(template.content.querySelector('.resource-workspace'));
 bindResourceSearch();
 for(const position of positions){const element=document.querySelector(position.selector);if(element){element.scrollTop=resetListScroll&&position.selector==='.resource-song-list'?0:position.top;element.scrollLeft=position.left;}}
 if(focusedTrack&&!resetListScroll)[...document.querySelectorAll('[data-resource-track]')].find(element=>element.dataset.resourceTrack===focusedTrack)?.focus({preventScroll:true});
 if(!resetListScroll){const selector=focusedVideo?'[data-task-video]':focusedExpand?'[data-task-expand]':null;if(selector)[...document.querySelectorAll(selector)].find(el=>(el.dataset.taskVideo||el.dataset.taskExpand)===(focusedVideo||focusedExpand))?.focus({preventScroll:true});}
 window.scrollTo(x,y);
}
