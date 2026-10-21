function moveResourceInEdit(videoId,targetTrackId,targetVersionId=''){
 if(!editMode)throw Error('请先进入编辑模式');
 const video=videos.find(v=>v.id===videoId),target=tracks.find(t=>t.id===targetTrackId);
 const source=video&&versions.find(v=>v.id===video.songVersionId);
 if(!video||!source)throw Error('资源或原唱已不存在，请刷新后重试');
 if(!target)throw Error('目标歌曲已不存在，请重新选择');
 if(source.trackId===target.id)throw Error('请选择其他歌曲条目');
 const choices=versions.filter(v=>v.trackId===target.id);
 let version=choices.find(v=>v.id===targetVersionId);
 if(choices.length&&!version)throw Error('请选择目标歌曲的原唱');
 if(!choices.length&&targetVersionId)throw Error('目标原唱已不存在，请重新选择');
 const identity=value=>{try{const url=new URL(value);if(url.hostname==='bilibili.com'||url.hostname.endsWith('.bilibili.com'))return window.NicokaraSearchRules.resourceIdentity(value);url.hash='';return url.href;}catch{return String(value);}},resourceKey=identity(video.url);
 const targetIds=new Set(choices.map(v=>v.id));
 if(videos.some(v=>v.id!==video.id&&targetIds.has(v.songVersionId)&&identity(v.url)===resourceKey))throw Error('目标歌曲已包含同一资源，未移动或删除任何资源');
 if(target.id==='unclassified-resources'||target.title==='未归类'){
  const classifiedIds=new Set(versions.filter(v=>{const track=tracks.find(t=>t.id===v.trackId);return track&&track.id!=='unclassified-resources'&&track.title!=='未归类';}).map(v=>v.id));
  if(videos.some(v=>v.id!==video.id&&classifiedIds.has(v.songVersionId)&&identity(v.url)===resourceKey))throw Error('该资源还在其他歌曲中，请选择具体歌曲，避免移入未归类后被自动合并');
 }
 recordEditUndo();
 if(!version){version={id:'version-moved-'+crypto.randomUUID(),trackId:target.id,displayName:source.displayName||'待确认原唱',tagIds:[...(source.tagIds||[])],note:source.note||''};versions.push(version);}
 video.songVersionId=version.id;
 rebuildIndexes();render();
 return {track:target,version};
}
function showMoveResource(videoId){
 if(!editMode)return;
 const video=videos.find(v=>v.id===videoId),source=video&&versions.find(v=>v.id===video.songVersionId);
 if(!video||!source){showEditNotice('资源已不存在，请刷新后重试');return;}
 const originalsByTrack=new Map();
 for(const original of versions){if(!originalsByTrack.has(original.trackId))originalsByTrack.set(original.trackId,[]);originalsByTrack.get(original.trackId).push(original);}
 document.querySelector('[data-resource-move-dialog]')?.remove();
 const dialog=document.createElement('dialog');dialog.className='edit-exit-dialog resource-move-dialog';dialog.setAttribute('data-resource-move-dialog','');dialog.setAttribute('aria-labelledby','resource-move-heading');
 dialog.innerHTML=`<form data-resource-move-form><h2 id="resource-move-heading">移动资源到其他歌曲</h2><p class="resource-move-caption">${esc(video.title)}</p><label for="resource-move-search">搜索目标歌曲<input id="resource-move-search" type="search" placeholder="输入歌名、别名或原唱" autocomplete="off"></label><label for="resource-move-track">目标歌曲<select id="resource-move-track" required></select></label><small data-resource-move-count></small><label for="resource-move-version">目标原唱<select id="resource-move-version" required disabled><option value="">请先选择歌曲</option></select></label><p>保留资源链接、标签、备注和收藏。移动先保存在编辑草稿中，可撤回；点击“保存编辑”后生效。</p><p data-resource-move-error role="status"></p><div class="edit-exit-actions"><button type="button" data-resource-move-cancel>取消</button><button type="submit" class="save-edit-button">移动到目标歌曲</button></div></form>`;
 const previous=document.activeElement;
 const close=()=>{dialog.close();dialog.remove();previous?.isConnected&&previous.focus();};
 dialog.querySelector('[data-resource-move-cancel]').onclick=close;
 dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
 dialog.addEventListener('close',()=>{dialog.remove();});
 const search=dialog.querySelector('input'),select=dialog.querySelector('#resource-move-track'),versionSelect=dialog.querySelector('#resource-move-version'),error=dialog.querySelector('[data-resource-move-error]');
 const fillVersions=()=>{
  error.textContent='';const target=tracks.find(t=>t.id===select.value),choices=versions.filter(v=>v.trackId===target?.id);
  versionSelect.disabled=!target;
  versionSelect.innerHTML=!target?'<option value="">请先选择歌曲</option>':!choices.length?`<option value="">沿用当前原唱：${esc(source.displayName||'待确认原唱')}</option>`:(choices.length>1?'<option value="">请选择目标原唱</option>':'')+choices.map(v=>`<option value="${esc(v.id)}">${esc(v.displayName)}</option>`).join('');
  versionSelect.required=choices.length>0;
 };
 const fillTracks=()=>{
  const terms=search.value.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  const candidates=tracks.filter(t=>t.id!==source.trackId&&terms.every(term=>[t.title,...t.aliases||[],...(originalsByTrack.get(t.id)||[]).map(v=>v.displayName)].join(' ').normalize('NFKC').toLowerCase().includes(term)));
  select.innerHTML='<option value="">请选择目标歌曲</option>'+candidates.slice(0,50).map(t=>`<option value="${esc(t.id)}">${esc(t.title)} · ${esc((originalsByTrack.get(t.id)||[]).map(v=>v.displayName).join('、')||'尚未设置原唱')}</option>`).join('');
  dialog.querySelector('[data-resource-move-count]').textContent=candidates.length>50?`共 ${candidates.length} 首，显示前 50 首，请搜索缩小范围。`:`${candidates.length} 首可选歌曲`;
  fillVersions();
 };
 search.oninput=fillTracks;select.onchange=fillVersions;fillTracks();
 dialog.querySelector('form').onsubmit=event=>{event.preventDefault();try{const moved=moveResourceInEdit(videoId,select.value,versionSelect.value);close();showEditNotice(`已移动到「${moved.track.title}」· ${moved.version.displayName}，请保存编辑。`);}catch(failure){error.textContent=failure.message;}};
 document.body.appendChild(dialog);dialog.showModal();search.focus();
}
