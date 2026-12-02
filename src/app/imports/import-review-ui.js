function importReviewData(){return {tags,tracks,versions,videos};}
function bindImportReviews(){
 if(!currentUser)return;
 const pending=tracks.filter(t=>t.importReview?.status==='pending');
 if(!pending.length||editMode)return;
 const notice=document.createElement('div');notice.className='import-review-notice';
 notice.innerHTML=`<span>有 ${pending.length} 首同名歌曲待核对</span> <button type="button">核对是否合并</button>`;
 root.querySelector('.topbar')?.after(notice);notice.querySelector('button').onclick=showImportReviews;
}
function showImportReviews(){
 if(!requireUserLogin())return;
 if(editMode){showEditNotice('请先保存或退出编辑模式');return;}
 const data=importReviewData(),pending=tracks.filter(t=>t.importReview?.status==='pending');
 const describe=t=>{
  const vs=versions.filter(v=>v.trackId===t.id),ids=new Set(vs.map(v=>v.id));
  return [t.tagIds.map(id=>tag(id)).filter(t=>t?.category==='企划').map(t=>t.name).join(' / '),singerDisplay(vs).full||'演唱者未添加',`${videos.filter(v=>ids.has(v.songVersionId)).length} 个资源`].filter(Boolean).join(' · ');
 };
 const card=(source,index)=>{
  const sourceId=esc(source.id), heading='same-title-'+index;
  const candidates=window.NicokaraImportReview.candidates(data,source);
  return `<article class="import-review-item" aria-labelledby="${heading}">
   <header class="import-review-source">
    <span class="import-review-origin">新导入</span>
    <div class="import-review-song">
     <h3 id="${heading}">${esc(source.title)}</h3>
     <p class="import-review-meta">${esc(describe(source))}</p>
    </div>
   </header>
   <section class="import-review-candidates" aria-labelledby="${heading}-candidates">
    <h4 id="${heading}-candidates">曲库已有同名歌曲</h4>
    ${candidates.length?`<ul class="import-review-candidate-list" role="list">${candidates.map((candidate,i)=>{
     const target=heading+'-target-'+i, blocked=candidate.importReview?.status==='pending';
     return `<li class="import-review-candidate">
      <div class="import-review-song" id="${target}"><strong>${esc(candidate.title)}</strong><p class="import-review-meta">${esc(describe(candidate))}</p></div>
      <button type="button" class="primary-button" aria-describedby="${target}" data-review-source="${sourceId}" data-review-target="${esc(candidate.id)}"${blocked?' disabled':''}>${blocked?'待先独立保留':'合并到这首'}</button>
     </li>`;
    }).join('')}</ul>`:'<p class="dialog-hint">没有可合并的同名曲目。</p>'}
   </section>
   <footer class="import-review-actions">
    <p class="dialog-hint">不是同一首歌？</p>
    <button type="button" data-review-source="${sourceId}">保留为独立歌曲</button>
   </footer>
  </article>`;
 };
 const title=pending.length?`同名歌曲核对 · ${pending.length.toLocaleString('zh-CN')} 首`:'同名歌曲核对';
 const overlay=modal(title, `
   ${pending.length?`<p>新导入的歌曲与曲库已有曲目重名，请确认是否为同一首歌。合并会保留双方原唱与全部资源。</p>${pending.map(card).join('')}`:'<p>全部同名歌曲已处理。</p>'}
   <p class="auth-error" role="status" data-review-status></p>
 `, {actions:'<button type="button" data-auth-close data-review-close>关闭</button>', onClose:render});
 overlay.classList.add('import-review-overlay','dialog-wide');
 const actions=overlay.querySelectorAll('[data-review-source]:enabled');
 actions.forEach(button=>button.onclick=async()=>{
  const status=overlay.querySelector('[data-review-status]');
  actions.forEach(b=>b.disabled=true);
  try{
   await saveVersionBackup('同名歌曲核对前备份');
   const target=window.NicokaraImportReview.resolve(importReviewData(),button.dataset.reviewSource,button.dataset.reviewTarget||null);
   if(button.dataset.reviewTarget){favorites=[...new Set(favorites.map(id=>id===button.dataset.reviewSource?target.id:id))];localStorage.setItem('nicokara-favorites',JSON.stringify(favorites));}
   rebuildIndexes();persistLibrary();overlay.remove();showImportReviews();
  }catch(error){status.textContent=error.message;actions.forEach(b=>b.disabled=false);}
 });
}
