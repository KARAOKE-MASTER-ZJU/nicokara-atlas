const resourceSearchSelection=new Set(),resourceSearchTags=new Set(),resourceFilterPages=new Map();
let resourceSearchQuery='',resourceSearchPageNumber=1,resourceSearchOnlySelected=false,resourceTagQuery='',resourceFiltersCollapsed=!!globalThis.matchMedia?.('(max-width: 700px)').matches;
function resourceSearchMatches(){
 const terms=searchTerms(resourceSearchQuery),labels=typeof tags==='undefined'?[]:tags;
 const matches=tracks.filter(t=>{
  const vs=versionsByTrack.get(t.id)||[];
  if(resourceSearchOnlySelected&&!resourceSearchSelection.has(t.id))return false;
  if(!matchesSearchFields([t.title],terms))return false;
  const chosen=[...resourceSearchTags].map(id=>labels.find(t=>t.id===id)).filter(t=>t&&t.scope==='track');
  return chosen.every(label=>(t.tagIds||[]).includes(label.id));
 });
 return sortSongSearchResults(matches,resourceSearchQuery,t=>t.title);
}
function resourceTagChip(label, remove = false, counts) {
 const count = counts ? counts.get(label.id)||0 : resourceSearchMatches().filter(track => (track.tagIds || []).includes(label.id)).length;
 return '<button type="button" class="tag '+(resourceSearchTags.has(label.id)?'selected':'')+'" data-resource-filter="'+esc(label.id)+'" title="'+esc(label.name)+'"><span>'+esc(label.name)+'</span>'+(remove?'<span>×</span>':'<small>'+count+'</small>')+'</button>';
}
function resourceSearchFilters(){
 const terms=searchTerms(resourceTagQuery), labels=tags.filter(t=>t.scope==='track'&&!t.mergedInto);
 const groups=[['企划',t=>t.category==='企划'||t.id.startsWith('metadata-project:')],['系列与组合',t=>['系列与组合','シリーズ'].includes(t.category)],['收录状态',t=>t.category==='收录状态'],['歌曲标签',t=>!['企划','系列与组合','シリーズ','收录状态'].includes(t.category)&&!t.id.startsWith('metadata-project:')]];
 const matches=resourceSearchMatches();
 const counts=new Map();
 matches.forEach(track=>(track.tagIds||[]).forEach(id=>counts.set(id,(counts.get(id)||0)+1)));
 return groups.map(([name,accept])=>{
  const list=labels.filter(accept).filter(t=>terms.length||resourceSearchTags.has(t.id)||(counts.get(t.id)||0)>0).filter(t=>matchesSearchFields([t.name,...(t.aliases||[])],terms)).sort((a,b)=>(counts.get(b.id)||0)-(counts.get(a.id)||0)||a.name.localeCompare(b.name));
  if(!list.length)return '';
  const pages=Math.ceil(list.length/10),current=Math.max(1,Math.min(resourceFilterPages.get(name)||1,pages));
  resourceFilterPages.set(name,current);
  return '<section data-label-group="'+esc(name)+'"><h3>'+esc(name)+'<span>'+list.length+'</span></h3><div>'+list.slice((current-1)*10,current*10).map(t=>resourceTagChip(t,false,counts)).join('')+'</div>'+tagPageControls(name,current,pages,'data-resource-filter-page')+'</section>';
 }).join('');
}
function resourceSearchPage(){
 const matches=resourceSearchMatches(),pages=Math.max(1,Math.ceil(matches.length/30));resourceSearchPageNumber=Math.min(resourceSearchPageNumber,pages);
 const shown=matches.slice((resourceSearchPageNumber-1)*30,resourceSearchPageNumber*30),active=resourceSearchJob&&['queued','running','paused'].includes(resourceSearchJob.status);
 return `<main class="resource-search-page"><header class="resource-page-heading"><div><h1>任务</h1></div><span class="entry-library-total">曲库共 ${tracks.length.toLocaleString()} 首</span></header><section class="entry-task-section" data-resource-job-host></section>${vocalProgressPanel()}${resourceCheckProgressPanel()}${importReviewPanel()}<div class="entry-methods">${admin()}${sourceImportPanel()}</div>${scheduledTasksPanel()}<section class="resource-finder-heading"><div><h2>查找资源</h2></div></section><div class="resource-workspace ${resourceFiltersCollapsed?'filters-collapsed':''}"><div class="filter-sidebar"><button type="button" class="filter-toggle" data-resource-filter-toggle aria-expanded="${!resourceFiltersCollapsed}" aria-controls="resource-filter-panel">${resourceFiltersCollapsed?'展开筛选':'收起筛选'}</button><aside id="resource-filter-panel" class="filter-panel" ${resourceFiltersCollapsed?'hidden':''}><div class="panel-title"><span>歌曲标签</span><button type="button" data-resource-reset-filters>清空</button></div><p class="tag-scope-description">按歌曲标签选择待搜索的歌曲</p>${resourceSearchTags.size?`<div class="selected-box"><div>${[...resourceSearchTags].map(id=>tags.find(t=>t.id===id&&t.scope==='track')).filter(Boolean).map(t=>resourceTagChip(t,true)).join('')}</div></div>`:''}<div class="tag-search"><input data-resource-tag-query autocomplete="off" value="${esc(resourceTagQuery)}" placeholder="搜索标签" aria-label="搜索标签"></div><div class="tag-groups">${resourceSearchFilters()}</div></aside></div><section class="resource-song-panel"><div class="resource-toolbar"><div class="search-box"><input data-resource-search-query autocomplete="off" aria-label="搜索歌名" placeholder="搜索歌名" value="${esc(resourceSearchQuery)}"></div><label class="resource-selected-toggle"><input type="checkbox" data-resource-only-selected ${resourceSearchOnlySelected?'checked':''}>只看已选</label></div><div class="resource-list-heading"><h2>匹配歌曲 <span>${matches.length}</span></h2><button type="button" data-resource-select-all>全选筛选结果</button><button type="button" data-resource-clear>清空选择</button></div><div class="resource-song-list">${shown.map(t=>`<label class="resource-song-row ${resourceSearchSelection.has(t.id)?'is-selected':''}"><input type="checkbox" data-resource-track="${esc(t.id)}" ${resourceSearchSelection.has(t.id)?'checked':''}><span><strong>${esc(t.title)}</strong><small title="${esc(singerDisplay(versionsByTrack.get(t.id)||[]).full)}">${esc(singerDisplay(versionsByTrack.get(t.id)||[]).short||'演唱者待核对')}</small></span></label>`).join('')||'<div class="resource-empty"><strong>没有匹配的歌曲</strong><p>尝试调整搜索内容或标签筛选。</p></div>'}</div><div class="resource-pagination"><span>${resourceSearchPageNumber} / ${pages} 页</span><button type="button" data-resource-page="${resourceSearchPageNumber-1}" ${resourceSearchPageNumber===1?'disabled':''}>上一页</button><button type="button" data-resource-page="${resourceSearchPageNumber+1}" ${resourceSearchPageNumber===pages?'disabled':''}>下一页</button></div><footer class="resource-selection-bar"><div><strong>已选 ${resourceSearchSelection.size} 首</strong><small>已选歌曲跨页保留；全选仅作用于当前筛选结果</small></div><button type="button" class="resource-start-button" data-resource-start ${resourceSearchSubmitting||!resourceSearchSelection.size?'disabled':''}>${resourceSearchSubmitting?'正在提交…':active?'加入搜索队列':'开始搜索资源'}</button></footer></section></div></main>`;
}
function bindResourceSearch(){
 if(page!=='resource-search'&&page!=='admin')return;
 document.querySelector('[data-resource-filter-toggle]').onclick=()=>{resourceFiltersCollapsed=!resourceFiltersCollapsed;refreshResourceSongList();};
 bindImeSearch(document.querySelector('[data-resource-tag-query]'),(value,selection)=>{resourceTagQuery=value;resourceFilterPages.clear();refreshResourceSongList();restoreSearchFocus(document.querySelector('[data-resource-tag-query]'),selection);});
 document.querySelectorAll('[data-resource-filter-page]').forEach(button=>button.onclick=()=>{const name=button.dataset.resourceFilterPage,position=window.scrollY;resourceFilterPages.set(name,Number(button.dataset.targetPage));refreshResourceSongList();revealTagGroup(name,'#resource-filter-panel',position);});

 bindImeSearch(document.querySelector('[data-resource-search-query]'),(value,selection)=>{resourceSearchQuery=value;resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});restoreSearchFocus(document.querySelector('[data-resource-search-query]'),selection);});
 document.querySelector('[data-resource-select-all]').onclick=()=>{resourceSearchMatches().forEach(t=>resourceSearchSelection.add(t.id));refreshResourceSelection();};
 document.querySelector('[data-resource-clear]').onclick=()=>{resourceSearchSelection.clear();refreshResourceSelection();};
 document.querySelector('[data-resource-reset-filters]').onclick=()=>{resourceSearchTags.clear();resourceTagQuery='';resourceFilterPages.clear();resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});};
 document.querySelector('[data-resource-only-selected]').onchange=e=>{resourceSearchOnlySelected=e.target.checked;resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});};
 document.querySelectorAll('[data-resource-filter]').forEach(el=>el.onclick=()=>{const id=el.dataset.resourceFilter;resourceSearchTags.has(id)?resourceSearchTags.delete(id):resourceSearchTags.add(id);resourceSearchPageNumber=1;refreshResourceSongList({resetListScroll:true});});
 document.querySelectorAll('[data-resource-page]').forEach(el=>el.onclick=()=>{resourceSearchPageNumber=Number(el.dataset.resourcePage);refreshResourceSongList({resetListScroll:true});});
 document.querySelectorAll('[data-resource-track]').forEach(el=>el.onchange=()=>{el.checked?resourceSearchSelection.add(el.dataset.resourceTrack):resourceSearchSelection.delete(el.dataset.resourceTrack);refreshResourceSelection();});
 document.querySelector('[data-resource-start]').onclick=()=>researchSelectedTracks([...resourceSearchSelection]);
}

function refreshResourceSelection() {
 if(resourceSearchOnlySelected){refreshResourceSongList();return;}
 document.querySelectorAll('[data-resource-track]').forEach(input=>{
  input.checked=resourceSearchSelection.has(input.dataset.resourceTrack);
  input.closest('.resource-song-row').classList.toggle('is-selected',input.checked);
 });
 const count=document.querySelector('.resource-selection-bar strong');
 if(count)count.textContent='已选 '+resourceSearchSelection.size+' 首';
 const start=document.querySelector('[data-resource-start]');
 if(start)start.disabled=resourceSearchSubmitting||!resourceSearchSelection.size;
}

function refreshResourceSongList({resetListScroll=false}={}) {
 const workspace = document.querySelector('.resource-workspace');
 if (!workspace) return;
 const positions=['.resource-song-list','#resource-filter-panel'].map(selector=>({selector,top:workspace.querySelector(selector)?.scrollTop||0,left:workspace.querySelector(selector)?.scrollLeft||0}));
 const focusedTrack=document.activeElement?.dataset?.resourceTrack;
 const x=window.scrollX,y=window.scrollY;
 const template = document.createElement('template');
 template.innerHTML = resourceSearchPage();
 workspace.replaceWith(template.content.querySelector('.resource-workspace'));
 bindResourceSearch();
 for(const position of positions){const element=document.querySelector(position.selector);if(element){element.scrollTop=resetListScroll&&position.selector==='.resource-song-list'?0:position.top;element.scrollLeft=position.left;}}
 if(focusedTrack&&!resetListScroll)[...document.querySelectorAll('[data-resource-track]')].find(element=>element.dataset.resourceTrack===focusedTrack)?.focus({preventScroll:true});
 window.scrollTo(x,y);
}
