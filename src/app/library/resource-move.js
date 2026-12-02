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
 const dialog=modal('移动资源到其他歌曲', `
   <p class="dialog-hint">${esc(video.title)}</p>
   <label>搜索目标歌曲<input id="resource-move-search" type="search" placeholder="输入歌名、别名或原唱" autocomplete="off"></label>
   <label>目标歌曲<select id="resource-move-track" aria-describedby="resource-move-count" required></select></label>
   <small class="dialog-hint" id="resource-move-count" data-resource-move-count></small>
   <label>目标原唱<select id="resource-move-version" required disabled><option value="">请先选择歌曲</option></select></label>
   <p class="dialog-hint">保留资源链接、标签、备注和收藏。保存编辑后生效。</p>
   <p class="auth-error" data-resource-move-error role="status"></p>
 `, {form:true, initialFocus:'#resource-move-search', actions:'<button type="button" data-auth-close data-resource-move-cancel>取消</button><button type="submit">移动到目标歌曲</button>'});
 dialog.setAttribute('data-resource-move-dialog','');
 dialog.querySelector('form').setAttribute('data-resource-move-form','');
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
 dialog.querySelector('form').onsubmit=event=>{event.preventDefault();try{const moved=moveResourceInEdit(videoId,select.value,versionSelect.value);dialog.remove();showEditNotice(`已移动到「${moved.track.title}」· ${moved.version.displayName}，请保存编辑。`);}catch(failure){error.textContent=failure.message;}};
}
