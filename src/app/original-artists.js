// Queries remain outside the library until the editor applies a choice.
function originalArtistTag(item) {
 return item && !item.mergedInto && (item.id.startsWith('performer-') || ['performer','歌手/乐队'].includes(item.category) || item.sidebarGroup==='歌手/乐队') && !['未添加','未标注','未知'].includes(item.name);
}
function missingOriginalArtist(data, trackId) {
 const track=data.tracks.find(t=>t.id===trackId);if(!track)return false;
 const songVersions=data.versions.filter(v=>v.trackId===trackId);
 const ids=[...(track.tagIds||[]),...songVersions.flatMap(v=>v.tagIds||[])];
 return !songVersions.some(v=>v.displayName?.trim()) && !ids.some(id=>originalArtistTag(data.tags.find(t=>t.id===id)));
}
function applyOriginalArtistChoice(data, result, candidate, createId) {
 const track=data.tracks.find(t=>t.id===result.trackId);
 if(!track || track.title!==result.sourceTitle || !missingOriginalArtist(data,track.id) || !candidate.artists?.length)return false;
 const provider=result.provider==='qq'?'qq':'netease';
 const ids=candidate.artists.map(artist=>{
  let item=data.tags.find(t=>originalArtistTag(t)&&t.name.normalize('NFKC')===artist.name.normalize('NFKC'));
  if(!item){const id=`performer-${provider}:${artist.id}`;item=data.tags.find(t=>t.id===id);if(!item){item={id,name:artist.name,scope:'songVersion',category:'歌手/乐队',sidebarScope:'song',sidebarGroup:'歌手/乐队',aliases:[]};data.tags.push(item);}}
  return item.id;
 });
 let targets=data.versions.filter(v=>v.trackId===track.id);
 if(!targets.length){const v={id:createId(),trackId:track.id,displayName:'',tagIds:[],note:''};data.versions.push(v);targets=[v];}
 for(const v of targets){
  v.tagIds=[...new Set([...(v.tagIds||[]).filter(id=>{const t=data.tags.find(t=>t.id===id);return !(id==='performer-unadded'||t&&['performer','歌手/乐队'].includes(t.category)&&['未添加','未标注','未知'].includes(t.name));}),...ids])];
  v.displayName=candidate.artists.map(a=>a.name).join('、');
  v.originalArtistSource={provider,selectedAt:new Date().toISOString(),artists:candidate.artists,evidence:candidate.evidence};
 }
 return true;
}

async function showOriginalArtistLookup(trackIds, provider) {
 if(!editMode||!batchMode||!trackIds.length)return;
 if(!provider){
  const picker=modal('<button class="auth-close" data-auth-close aria-label="关闭">×</button><h2>选择查询平台</h2><p>网易云按平台原曲标记匹配；QQ 音乐提供同名演唱者候选，由你确认原唱。</p><div class="original-provider-options"><button type="button" data-original-provider="netease">网易云音乐</button><button type="button" data-original-provider="qq">QQ 音乐</button></div>');
  picker.querySelectorAll('[data-original-provider]').forEach(button=>button.onclick=()=>{picker.remove();void showOriginalArtistLookup(trackIds,button.dataset.originalProvider);});
  return;
 }
 const providerName=provider==='qq'?'QQ 音乐':'网易云音乐';
 if(!cloud.findOriginalArtists){showEditNotice('当前服务器尚未支持原唱查询');return;}
 const data={tags,tracks,versions};
 const sample=tracks.filter(track=>trackIds.includes(track.id)&&missingOriginalArtist(data,track.id)).map(track=>({trackId:track.id,sourceTitle:track.title,aliases:(track.aliases||[]).slice(0,10)}));
 if(!sample.length){showEditNotice('所选范围没有未标注歌手的歌曲');return;}
 const overlay=modal(`<button class="auth-close" data-auth-close aria-label="关闭">×</button><header class="original-lookup-heading"><span class="original-lookup-eyebrow">${providerName} · 原唱匹配</span><h2 id="original-lookup-title">查找原唱</h2><p>已选 ${sample.length} 首未标注歌曲。唯一匹配默认收起，冲突项请手动选择。</p></header><p role="status" data-original-progress></p><div class="original-lookup-results"></div><div class="original-lookup-actions"><span>应用到编辑草稿，保存后生效</span><button type="button" data-original-stop>停止查询</button><button type="button" data-original-apply disabled>应用所选原唱</button></div>`);
 overlay.querySelector('.auth-dialog').classList.add('original-lookup-dialog');
 overlay.querySelector('.auth-dialog').setAttribute('role','dialog');
 overlay.querySelector('.auth-dialog').setAttribute('aria-modal','true');
 overlay.querySelector('.auth-dialog').setAttribute('aria-labelledby','original-lookup-title');
 const progress=overlay.querySelector('[data-original-progress]'),list=overlay.querySelector('.original-lookup-results'),applyButton=overlay.querySelector('[data-original-apply]'),stopButton=overlay.querySelector('[data-original-stop]');
 const results=[];let stopped=false,applied=false,paused=false;
 const pauseButton=document.createElement('button');pauseButton.type='button';pauseButton.textContent='暂停查询';stopButton.before(pauseButton);
 pauseButton.onclick=()=>{paused=!paused;pauseButton.textContent=paused?'继续查询':'暂停查询';progress.textContent=paused?'已暂停，当前查询完成后保留结果，继续后查询剩余歌曲。':'正在继续查询…';};
 stopButton.onclick=()=>{stopped=true;stopButton.disabled=true;progress.textContent='正在停止，已查询的结果会保留';};
 function appendResult(result,index){
  const row=document.createElement('details');row.className='original-lookup-row';
  const candidates=result.candidates||[];
  row.open=candidates.length!==1||candidates[0]?.requiresConfirmation===true;
  row.dataset.matchState=candidates.length===1?'unique':candidates.length>1?'conflict':'unresolved';
  row.innerHTML=`<h3>${esc(result.sourceTitle)}</h3><p>${result.error?esc(result.error):candidates.length>1?'原唱冲突：请选择一个，或跳过':candidates.length?'找到原唱候选':'未找到明确原唱，可稍后重试或手动添加'}</p>${candidates.map((candidate,c)=>`<label class="original-lookup-choice"><input type="radio" name="original-${index}" value="${c}" ${candidates.length===1&&!candidate.requiresConfirmation&&!candidate.evidence.some(e=>e.versionDifference)?'checked':''}><strong>${esc(candidate.artists.map(a=>a.name).join('、'))}</strong></label><div class="original-lookup-evidence">${candidate.evidence.slice(0,6).map(e=>`<a href="${provider==='qq'?'https://y.qq.com/n/ryqq/songDetail/'+encodeURIComponent(e.songId):'https://music.163.com/song?id='+encodeURIComponent(e.songId)}" target="_blank" rel="noopener noreferrer">${esc(e.title)}</a><span> ${esc(e.album)}${e.type==='cover-link'?` · 翻唱关联：${esc(e.viaArtists.join('、'))}`:e.type==='search-match'?' · QQ 音乐搜索候选，请核对原唱':' · 平台原曲标记'}${e.versionDifference?' · 原曲版本名不同':''}</span>`).join('<br>')}</div>`).join('')}<label class="original-lookup-choice"><input type="radio" name="original-${index}" value="skip" ${candidates.length!==1||candidates[0]?.requiresConfirmation||candidates[0]?.evidence.some(e=>e.versionDifference)?'checked':''}>跳过</label>`;
  const heading=row.querySelector('h3');const summary=document.createElement('summary');
  summary.append(heading);const badge=document.createElement('span');badge.className='original-lookup-badge';badge.textContent=candidates.length===1?(candidates[0].requiresConfirmation?'待确认':'唯一匹配'):candidates.length>1?'待选择':'无结果';summary.append(badge);
  if(candidates.length===1){const artist=document.createElement('span');artist.className='original-lookup-artist';artist.textContent=candidates[0].artists.map(a=>a.name).join('、');summary.append(artist);}
  const body=document.createElement('div');body.className='original-lookup-body';while(row.firstChild)body.append(row.firstChild);row.append(summary,body);list.append(row);
 }
 for(const item of sample){
  while(paused&&!stopped&&overlay.isConnected&&editMode)await new Promise(resolve=>setTimeout(resolve,100));
  if(stopped||!overlay.isConnected||!editMode)break;
  progress.textContent=`正在查询 ${results.length+1} / ${sample.length}：${item.sourceTitle}`;
  let result;
  try{result={...item,...await cloud.findOriginalArtists(item.sourceTitle,item.aliases,adminSession?.access_token,provider)};}
  catch(error){result={...item,candidates:[],error:error.message};if([401,403,404].includes(error.status))stopped=true;}
  if(!overlay.isConnected||!editMode)return;
  result.provider=provider;results.push(result);appendResult(result,results.length-1);
  await new Promise(resolve=>setTimeout(resolve,600));
 }
 if(!overlay.isConnected||!editMode)return;
 progress.textContent=`${stopped?'已停止。':''}已查询 ${results.length} / ${sample.length} 首；${results.filter(r=>r.candidates.length>1).length} 首原唱冲突，${results.filter(r=>!r.candidates.length).length} 首无结果或查询失败。`;
 pauseButton.disabled=true;
 stopButton.hidden=true;applyButton.disabled=!results.some(r=>r.candidates.length);
 applyButton.onclick=()=>{
  if(applied||!editMode)return;
  let count=0,skipped=0;
  results.forEach((result,index)=>{
   const value=overlay.querySelector(`input[name="original-${index}"]:checked`)?.value;
   if(value===undefined||value==='skip')return;
   const candidate=result.candidates[Number(value)];if(!candidate)return;
   if(applyOriginalArtistChoice({tags,tracks,versions},result,candidate,()=>`version-${provider}-${crypto.randomUUID()}`))count++;else skipped++;
  });
  applied=true;overlay.remove();rebuildIndexes();render();
  showEditNotice(`已补标 ${count} 首原唱，保存后生效${skipped?`；${skipped} 首已被修改，保留现有标注`:''}`);
 };
}
