let manualResourceTarget=null,manualResourceDraft='',manualResourceVersion='',manualResourceSubmitting=false,manualResourceStatus='';
function canManuallyAddResources(){return resourceSearchSelection.size===1&&taskSelectedTrackIds().length===1;}
function manualResourceForm(){
 if(!manualResourceTarget)return '';
 const track=tracks.find(t=>t.id===manualResourceTarget);if(!track)return '';
 const choices=versionsByTrack.get(track.id)||[];
 return `<form class="manual-resource-form" data-manual-resource-form><h3>为「${esc(track.title)}」添加资源</h3><label for="manual-resource-version">原唱<select id="manual-resource-version" ${manualResourceSubmitting?'disabled':''} ${choices.length>1?'required':''}>${choices.length>1?'<option value="">请选择原唱</option>':choices.length===0?'<option value="">待确认原唱（自动创建）</option>':''}${choices.map(v=>`<option value="${esc(v.id)}" ${v.id===manualResourceVersion?'selected':''}>${esc(v.displayName)}</option>`).join('')}</select></label><label for="manual-resource-links">Bilibili 视频链接<textarea id="manual-resource-links" rows="5" required ${manualResourceSubmitting?'disabled':''} placeholder="每行一个视频链接，最多 50 个" aria-describedby="manual-resource-help">${esc(manualResourceDraft)}</textarea></label><p id="manual-resource-help" class="field-help">直接添加到所选歌曲，不做内容筛选或歌曲匹配，只识别 On/Off Vocal。未指定分 P 时添加全部分 P；链接带 ?p= 时只添加该分 P。已有资源不会重复添加；无法判断人声时保留资源，标为未标注 Vocal。</p><div class="task-action-buttons"><button type="submit" ${manualResourceSubmitting?'disabled':''}>${manualResourceSubmitting?'正在提交…':'添加到这首歌'}</button><button type="button" data-manual-resource-close ${manualResourceSubmitting?'disabled':''}>关闭</button></div><p role="status" data-manual-resource-status>${esc(manualResourceStatus)}</p></form>`;
}
function openManualResourceImport(){
 if(!canManuallyAddResources())return;
 if(!requireUserLogin())return;
 if(hasUnsavedEditChanges()){showEditNotice('请先保存编辑内容，再添加资源。');return;}
 manualResourceTarget=[...resourceSearchSelection][0];manualResourceDraft='';manualResourceStatus='';
 const choices=versionsByTrack.get(manualResourceTarget)||[];manualResourceVersion=choices.length===1?choices[0].id:'';
 refreshResourceSongList();document.getElementById('manual-resource-links')?.focus();
}
function bindManualResourceImport(){
 const button=document.querySelector('[data-task-manual-add]');if(button)button.onclick=openManualResourceImport;
 const form=document.querySelector('[data-manual-resource-form]');if(!form)return;
 const links=form.querySelector('textarea'),version=form.querySelector('select'),status=form.querySelector('[data-manual-resource-status]');
 links.oninput=()=>{manualResourceDraft=links.value;};version.onchange=()=>{manualResourceVersion=version.value;};
 form.querySelector('[data-manual-resource-close]').onclick=()=>{if(manualResourceSubmitting)return;manualResourceTarget=null;refreshResourceSongList();document.querySelector('[data-task-manual-add]')?.focus();};
 form.onsubmit=async event=>{
  event.preventDefault();if(manualResourceSubmitting)return;
  if(!canManuallyAddResources()||[...resourceSearchSelection][0]!==manualResourceTarget){status.textContent='请只选中当前目标歌曲后再提交。';return;}
  if(hasUnsavedEditChanges()){status.textContent='请先保存编辑内容，再添加资源。';return;}
  const urls=links.value.trim().split(/\s+/u).filter(Boolean),trackId=manualResourceTarget,versionId=version.value;
  if(!urls.length||urls.length>50){status.textContent='请输入 1 至 50 个视频链接，每行一个。';return;}
  if((versionsByTrack.get(trackId)||[]).length>1&&!versionId){status.textContent='请选择原唱。';return;}
  manualResourceDraft=links.value;manualResourceVersion=versionId;manualResourceSubmitting=true;
  form.querySelectorAll('button,textarea,select').forEach(el=>el.disabled=true);status.textContent='正在提交…';
  try{
   const job=await cloud.startManualResourceImport({trackId,versionId:versionId||null,urls},adminSession?.access_token);
   if(typeof observedResourceJobIds!=='undefined')observedResourceJobIds.add(job.id);
   manualResourceStatus=`已提交 ${urls.length} 个链接，资源将在后台直接添加到所选歌曲，关闭网页后仍会继续。`;
   manualResourceDraft='';
  }catch(error){manualResourceStatus=error.message||'提交失败，请重试。';}
  finally{manualResourceSubmitting=false;refreshResourceSongList();}
  void pollResourceSearch();
 };
}
