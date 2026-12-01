const importReviewSaving=new Set(),importReviewCandidateCache=new Map();let importReviewCacheTracks=null,importReviewCacheVersions=null,importReviewRefreshPending=false;
function cachedImportReviewCandidates(query,automatic=false){const currentVersions=typeof versions==='undefined'?null:versions;if(importReviewCacheTracks!==tracks||importReviewCacheVersions!==currentVersions){importReviewCandidateCache.clear();importReviewCacheTracks=tracks;importReviewCacheVersions=currentVersions;}const key=JSON.stringify([query,automatic]);if(!importReviewCandidateCache.has(key)){if(importReviewCandidateCache.size>100)importReviewCandidateCache.clear();importReviewCandidateCache.set(key,collectionSearchCandidates(query,{automatic}));}return [...importReviewCandidateCache.get(key)];}
function importReviewCandidateOptions(payload,query=''){
 query=query.trim();
 if(query)return cachedImportReviewCandidates(query);
 const sourceQuery=typeof window!=='undefined'&&window.NicokaraNewResources?.sourceCandidateQuery?window.NicokaraNewResources.sourceCandidateQuery(payload.item,payload.part):payload.part.part||payload.item.title;
 const candidates=[...new Set([sourceQuery,payload.item.title])].flatMap(text=>cachedImportReviewCandidates(text,true));
 return [...new Map(candidates.map(candidate=>[candidate.track.id,candidate])).values()];
}
let sourceImportSubmitting=false,importReviewsLoading=false,importReviewPage=1,importReviewState={items:[],total:0};
function sourceImportPanel(){
 return `<section class="collection-import-panel source-import-panel" id="task-import"><header class="collection-import-heading"><h2>链接导入</h2></header><div class="collection-import-body"><label for="sourceImportInput">B 站链接或 UID<input id="sourceImportInput" placeholder="粘贴 B 站链接或输入 UID"></label><button type="button" class="batch-search-button" id="sourceImportStart">开始导入</button><small class="field-help">支持视频、UP 主空间、合集和收藏夹链接。</small><p id="sourceImportStatus" class="field-help" role="status"></p></div></section>`;
}
function importReviewCollapsed(){try{return localStorage.getItem('atlas-import-reviews-collapsed')==='true';}catch{return false;}}
function importReviewPanel(){const collapsed=importReviewCollapsed();return `<section ${importReviewState.total?'':'hidden'} id="task-reviews" class="source-import-reviews ${collapsed?'reviews-collapsed':''}"><header class="collection-import-heading"><h2 id="importReviewCount">待核对</h2><button type="button" data-toggle-import-reviews aria-expanded="${!collapsed}" aria-controls="importReviewResults" aria-label="${collapsed?'展开待核对':'收起待核对'}">${collapsed?'展开':'收起'}</button></header><div id="importReviewResults"></div><div id="importReviewPagination" class="resource-pagination"></div><p id="importReviewStatus" class="field-help" role="status"></p></section>`;}
function importReviewVersionOptions(vs){return (vs.length===1?'':'<option value="">待确认演唱者</option>')+vs.map(v=>`<option value="${esc(v.id)}">${esc(v.displayName)}</option>`).join('');}
function reconcileImportReviewCards(results,items,renderCard){
 const existing=new Map([...results.querySelectorAll('[data-import-review]')].map(node=>[node.dataset.importReview,node]));
 const fresh=[];
 if(items.length)for(const node of [...results.children])if(!node.dataset.importReview)node.remove();
 for(const [index,row] of items.entries()){
  const signature=JSON.stringify(row.payload);let node=existing.get(row.id);
  existing.delete(row.id);
  if(!node||node.reviewSignature!==signature){
   const template=document.createElement('template');template.innerHTML=renderCard(row,index);
   const replacement=template.content.firstElementChild;
   replacement.reviewSignature=signature;
   if(node)node.replaceWith(replacement);
   node=replacement;fresh.push(index);
  }
  const position=results.children[index];
  if(position!==node)results.insertBefore(node,position||null);
 }
 existing.forEach(node=>node.remove());
 if(!items.length)results.innerHTML='<p class="field-help">暂无待核对资源。</p>';
 return fresh;
}
async function refreshImportReviews(force=false){
 const results=document.getElementById('importReviewResults');if(!results||!cloud.getImportReviews)return;
 if(importReviewsLoading){if(force)importReviewRefreshPending=true;return;}
 if(importReviewSaving.size){if(force)importReviewRefreshPending=true;return;}
 if(!force&&document.activeElement?.closest?.('.source-import-reviews'))return;
 importReviewsLoading=true;
 try{
  const state=await cloud.getImportReviews(importReviewPage);
  if(importReviewSaving.size){importReviewRefreshPending=true;return;}
  if(importReviewPage>Math.max(1,Math.ceil(state.total/30))){importReviewPage=Math.max(1,Math.ceil(state.total/30));importReviewsLoading=false;return refreshImportReviews(true);}
  const same=JSON.stringify(state)===JSON.stringify(importReviewState)&&results.dataset.loaded==='true';importReviewState=state;
  results.closest('.source-import-reviews').hidden=!state.total;
  const count=document.getElementById('task-review-count');
  if(count){count.hidden=!state.total;count.textContent=`(${state.total})`;}
  document.getElementById('importReviewCount').textContent='待核对（'+state.total+'）';if(same)return;
  results.dataset.loaded='true';
  const fresh=reconcileImportReviewCards(results,state.items,(row,index)=>{
   const {item,part,reason}=row.payload;
   const reasonLabel=({'conflicting-song':'标题与分 P 不一致','ambiguous-song':'歌曲不唯一','ambiguous-version':'原唱不唯一','identity-conflict':'歌名或歌手待确认','uncertain-part-credit':'分 P 歌手待确认','placeholder':'可能是预告或占位视频',fuzzy:'仅有模糊候选'})[reason]||'归属待核对';
   const candidates=importReviewCandidateOptions(row.payload).map(candidate=>candidate.track);
   return `<article class="source-review-item" data-import-review="${esc(row.id)}">
     <div class="review-summary">
       <strong>${esc(item.title)} / P${Number(part.page)||1}${part.part?' · '+esc(part.part):''}</strong>
       <small>${esc(reasonLabel)} · ${esc(item.author||'未知 UP 主')} · ${esc(typeof part.duration==='string'&&part.duration.includes(':')?part.duration:formatDuration(part.duration))}</small>
       ${candidates.length?`<small>可能是：${esc(candidates.map(t=>t.title).join(' / '))}</small>`:''}
       <a href="https://www.bilibili.com/video/${esc(item.bvid)}/?p=${Number(part.page)||1}" target="_blank" rel="noopener noreferrer">查看资源</a>
     </div>
     <div class="review-controls">
       <label>选择歌曲<input data-review-query="${index}" placeholder="输入歌名搜索"></label>
       <div class="collection-song-candidates" data-review-candidates="${index}"></div>
       <div class="review-actions"><button type="button" data-review-unclassified="${index}">暂存未归类</button><button type="button" data-review-ignore="${index}">忽略</button></div>
     </div>
   </article>`;
  });
  const articleFor=index=>[...results.querySelectorAll('[data-import-review]')].find(node=>node.dataset.importReview===state.items[index].id);
  const pages=Math.max(1,Math.ceil(state.total/30));document.getElementById('importReviewPagination').innerHTML=`<span>${importReviewPage} / ${pages} 页</span><button type="button" data-import-review-page="${importReviewPage-1}" ${importReviewPage===1?'disabled':''}>上一页</button><button type="button" data-import-review-page="${importReviewPage+1}" ${importReviewPage===pages?'disabled':''}>下一页</button>`;
  document.querySelectorAll('[data-import-review-page]').forEach(button=>button.onclick=()=>{importReviewPage=Number(button.dataset.importReviewPage);void refreshImportReviews(true);});
  const resolve=async(index,action,trackId,versionId,targets)=>{
   const status=document.getElementById('importReviewStatus');
   if(editMode||hasUnsavedEditChanges()){status.textContent='请先保存编辑内容，再核对资源。';return;}
   const reviewId=state.items[index].id;if(importReviewSaving.has(reviewId))return;importReviewSaving.add(reviewId);
   const article=articleFor(index),controls=[...article.querySelectorAll('button,input,select')].map(element=>({element,disabled:element.disabled}));controls.forEach(({element})=>element.disabled=true);article.setAttribute('aria-busy','true');status.textContent='正在保存核对结果…';
   try{const result=await cloud.resolveImportReview({id:state.items[index].id,action,trackId,versionId,targets},adminSession?.access_token);status.textContent=result.added?'资源已加入所选歌曲，刷新页面查看。':'核对记录已保存。';article.remove();importReviewSaving.delete(reviewId);results.dataset.loaded='false';await refreshImportReviews(true);}
   catch(error){status.textContent=error.message;controls.forEach(({element,disabled})=>element.disabled=disabled);}
   finally{importReviewSaving.delete(reviewId);article.removeAttribute('aria-busy');}
  };
  const fill=(index,query='')=>{
   const holder=articleFor(index).querySelector('[data-review-candidates]');
   const payload=state.items[index].payload;
   const options=importReviewCandidateOptions(payload,query);
   holder.innerHTML=options.map(({track,kind})=>{
    const vs=versionsByTrack.get(track.id)||[];
    return `<div class="source-review-choice"><strong><label class="review-select-label"><input type="checkbox" data-review-select="${esc(track.id)}">${esc(track.title)}</label></strong><small>${esc(kind)}</small><select data-review-version="${esc(track.id)}" aria-label="选择原唱">${importReviewVersionOptions(vs)}</select><button type="button" data-review-match="${esc(track.id)}">加入这首歌</button></div>`;
   }).join('')||'<small>没有候选，可换一个关键词搜索，或暂存未归类。</small>';
   if(options.length){const confirm=document.createElement('button');confirm.type='button';confirm.textContent='加入所选歌曲';confirm.disabled=true;holder.append(confirm);const selected=()=>[...holder.querySelectorAll('[data-review-select]:checked')];holder.querySelectorAll('[data-review-select]').forEach(check=>check.onchange=()=>{confirm.disabled=!selected().length;});confirm.onclick=()=>void resolve(index,'match',undefined,undefined,selected().map(check=>({trackId:check.dataset.reviewSelect,versionId:check.closest('.source-review-choice').querySelector('select').value||undefined})));}
   holder.querySelectorAll('[data-review-match]').forEach(button=>button.onclick=()=>{const select=button.parentElement.querySelector('select');void resolve(index,'match',button.dataset.reviewMatch,select.value||undefined);});
  };
  for(const index of fresh){
   const article=articleFor(index);fill(index);
   const input=article.querySelector('[data-review-query]');let composing=false;
   input.oncompositionstart=()=>{composing=true;};input.oncompositionend=()=>{composing=false;fill(index,input.value);};input.oninput=()=>{if(!composing)fill(index,input.value);};
   article.querySelector('[data-review-unclassified]').onclick=()=>void resolve(index,'unclassified');
   article.querySelector('[data-review-ignore]').onclick=()=>void resolve(index,'ignore');
  }
 }catch(error){document.getElementById('importReviewStatus').textContent='核对列表暂时无法读取：'+error.message;}
 finally{importReviewsLoading=false;if(importReviewRefreshPending){importReviewRefreshPending=false;void refreshImportReviews(true);}}
}
function bindSourceImport(){
 const reviewToggle=document.querySelector('[data-toggle-import-reviews]');if(reviewToggle)reviewToggle.onclick=()=>{const panel=reviewToggle.closest('.source-import-reviews'),collapsed=panel.classList.toggle('reviews-collapsed');try{localStorage.setItem('atlas-import-reviews-collapsed',String(collapsed));}catch{}reviewToggle.textContent=collapsed?'展开':'收起';reviewToggle.setAttribute('aria-expanded',String(!collapsed));reviewToggle.setAttribute('aria-label',collapsed?'展开待核对':'收起待核对');};
 importReviewCandidateCache.clear();
 const start=document.getElementById('sourceImportStart');if(!start)return;
 const input=document.getElementById('sourceImportInput'),status=document.getElementById('sourceImportStatus');
 start.onclick=async()=>{
  if(sourceImportSubmitting)return;
  if(editMode||hasUnsavedEditChanges()){status.textContent='请先保存编辑内容，再提交后台任务。';return;}
  if(!input.value.trim()){status.textContent='请输入 Bilibili 链接或 UP 主 UID。';return;}
  if(!cloud.startResourceImport){status.textContent='服务器尚未支持后台导入。';return;}
  sourceImportSubmitting=true;start.disabled=true;status.textContent='正在提交任务…';
  const source={input:input.value.trim()};
  try{const job=await cloud.startResourceImport(source,adminSession?.access_token);observedResourceJobIds.add(job.id);input.value='';await pollResourceSearch();status.textContent='已开始导入，任务 '+job.id+'。关闭网页后仍会继续。';}
  catch(error){status.textContent=error.message;}
  finally{sourceImportSubmitting=false;start.disabled=false;}
 };
 void refreshImportReviews(true);
}
