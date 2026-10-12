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
 document.querySelector('.import-review-overlay')?.remove();
 const data=importReviewData(),pending=tracks.filter(t=>t.importReview?.status==='pending');
 const describe=t=>{
  const vs=versions.filter(v=>v.trackId===t.id),ids=new Set(vs.map(v=>v.id));
  return [t.tagIds.map(id=>tag(id)).filter(t=>t?.category==='企划').map(t=>t.name).join(' / '),singerDisplay(vs).full||'演唱者未添加',`${videos.filter(v=>ids.has(v.songVersionId)).length} 个资源`].filter(Boolean).join(' · ');
 };
 const overlay=document.createElement('div');overlay.className='history-overlay import-review-overlay';
 overlay.innerHTML=`<section class="history-dialog" role="dialog" aria-modal="true" aria-label="同名歌曲核对"><header class="history-head"><strong>同名歌曲核对</strong><button type="button" data-review-close aria-label="关闭">×</button></header><div class="history-list"><p>核对作品信息后选择合并或独立保留。合并会保留演唱版本与资源；未处理条目会继续提示。</p>${pending.length?pending.map(t=>`<article class="import-review-item"><h3>${esc(t.title)}</h3><p>新导入：${esc(describe(t))}</p>${window.NicokaraImportReview.candidates(data,t).map(c=>`<div><strong>${esc(c.title)}</strong><p>${esc(describe(c))}</p><button type="button" data-review-source="${esc(t.id)}" data-review-target="${esc(c.id)}"${c.importReview?.status==='pending'?' disabled':''}>${c.importReview?.status==='pending'?'候选也待核对，请先独立保留':'合并到这首'}</button></div>`).join('')}<button type="button" data-review-source="${esc(t.id)}">保留为不同歌曲</button><hr></article>`).join(''):'<p>全部同名歌曲已处理。</p>'}<p role="status" data-review-status></p></div></section>`;
 document.body.append(overlay);overlay.querySelector('[data-review-close]').onclick=()=>{overlay.remove();render();};
 overlay.querySelectorAll('[data-review-source]').forEach(button=>button.onclick=async()=>{
  const status=overlay.querySelector('[data-review-status]');
  overlay.querySelectorAll('[data-review-source]').forEach(b=>b.disabled=true);
  try{
   await saveVersionBackup('同名歌曲核对前备份');
   const target=window.NicokaraImportReview.resolve(importReviewData(),button.dataset.reviewSource,button.dataset.reviewTarget||null);
   if(button.dataset.reviewTarget){favorites=[...new Set(favorites.map(id=>id===button.dataset.reviewSource?target.id:id))];localStorage.setItem('nicokara-favorites',JSON.stringify(favorites));}
   rebuildIndexes();persistLibrary();overlay.remove();render();showImportReviews();
  }catch(error){status.textContent=error.message;overlay.querySelectorAll('[data-review-source]').forEach(b=>b.disabled=false);}
 });
 overlay.querySelector('[data-review-close]').focus();
}
