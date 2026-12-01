let scheduledTasks=[],scheduleLoading=false,scheduleLoaded=false,scheduleError='',scheduleDraft=null,scheduleBusy=false;
let subscriptionTiming={cadence:'daily',time:'05:00',weekday:1};
let subscriptionsExpanded=false;
const scheduleKinds={scan:{name:'资源有效性扫描'},metadata:{name:'数据库更新'},subscription:{name:'订阅收藏集更新'}};
const scheduleSources={bandori:'BanG Dream! 歌曲数据库同步',llfans:'Love Live! 数据库更新',fuji:'アイドルマスター数据库更新'};
function scheduleTaskLabel(task){return task.kind==='metadata'?scheduleSources[task.config.source]:scheduleKinds[task.kind]?.name||'定时任务';}
function scheduleTaskOrder(task){return task.kind==='scan'?0:task.kind==='metadata'?1+Math.max(0,Object.keys(scheduleSources).indexOf(task.config.source)):4;}
const scheduleWeekdays=['周日','周一','周二','周三','周四','周五','周六'];
function scheduleDate(value){return value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'未执行';}
function scheduleFrequency(config){return config.cadence==='hourly'?'每小时整点':(config.cadence==='weekly'?scheduleWeekdays[config.weekday]:'每天')+' '+config.time;}
function scheduledTasksPanel(){
 return `<section class="scheduled-tasks-panel" id="task-schedules" aria-label="定时任务与订阅"><div data-schedule-list-host>${scheduleListMarkup()}</div><p class="schedule-notice" data-schedule-notice role="status"></p></section>`;
}
function scheduleListMarkup(){
 const maintenance=rows=>`<section class="schedule-maintenance"><header class="schedule-heading"><h2>自动维护任务</h2></header><div data-schedule-form-host>${scheduleDraft?.kind==='subscription'?'':scheduleFormMarkup()}</div><div class="schedule-automations">${rows}</div></section>`;
 if(scheduleError)return maintenance(`<p class="schedule-error" role="alert">${esc(scheduleError)}</p>`);
 if(!scheduleLoaded)return maintenance('<p class="resource-muted">正在加载…</p>');

 const renderTask=task=>{
  const busy=['running','submitted'].includes(task.last_status),status=task.config.sourceUnavailable?'来源已失效 · 已停止更新':({running:'正在执行',submitted:'进行中',completed:'已结束',failed:'执行失败',cancelled:'已中断'})[task.last_status]||'未执行';
  return `<article class="schedule-card${task.kind==='subscription'?' subscription-row':''}"><div class="schedule-card-heading"><div><strong>${esc(task.kind==='subscription'?(task.config.sourceInfo?.title||task.name):task.name)}</strong></div>${task.kind==='subscription'?`<button type="button" class="subscription-delete-button" data-schedule-action="delete" data-schedule-id="${esc(task.id)}" aria-label="删除订阅：${esc(task.config.sourceInfo?.title||task.name)}" ${busy?'disabled title="更新完成后可删除订阅"':''}>删除订阅</button>`:`<span class="schedule-state ${task.enabled?'is-enabled':''}">${task.enabled?'已启用':'已暂停'}</span>`}</div>${task.kind==='subscription'?subscriptionSourceMarkup(task):''}${task.kind==='subscription'?`<p class="subscription-last-run">${task.last_run_at?'最近更新：'+scheduleDate(task.last_run_at)+' · '+status:'未更新'}</p>`:`<dl class="schedule-times"><div><dt>更新频率</dt><dd>${esc(scheduleFrequency(task.config))}</dd></div><div><dt>下次执行</dt><dd>${task.enabled?scheduleDate(task.next_run_at):'暂停中'}</dd></div><div><dt>上次执行</dt><dd>${task.last_run_at?scheduleDate(task.last_run_at)+' · '+status:'未执行'}</dd></div></dl>`}${task.last_result?.summary?`<p class="schedule-result" ${task.last_status==='failed'?'role="alert"':''}>${esc(task.last_result.summary)}</p>`:''}${task.kind==='subscription'?'':`<div class="schedule-actions"><button type="button" data-schedule-action="${task.enabled?'disable':'enable'}" data-schedule-id="${esc(task.id)}">${task.enabled?'暂停':'启用'}</button><button type="button" data-schedule-action="run" data-schedule-id="${esc(task.id)}" ${busy?'disabled':''}>立即执行</button><button type="button" data-schedule-edit="${esc(task.id)}" ${busy?'disabled':''}>设置</button></div>`}</article>`;
 };
 const fixed=scheduledTasks.filter(task=>task.kind!=='subscription').sort((a,b)=>scheduleTaskOrder(a)-scheduleTaskOrder(b));
 const subscriptions=scheduledTasks.filter(task=>task.kind==='subscription');
 const availableSubscriptions=subscriptions.filter(task=>!task.config.sourceUnavailable);
 return `<div class="schedule-list">
   ${maintenance(fixed.map(renderTask).join('') || '<p class="resource-muted">暂无任务</p>')}
   <section class="schedule-subscriptions" aria-label="B 站来源订阅">
     <header class="subscription-group-heading"><h2>B 站来源订阅</h2><span>${subscriptions.length} 个订阅 · ${esc(scheduleFrequency(subscriptionTiming))}</span><button type="button" data-schedule-new="subscription">添加订阅</button><button type="button" data-subscriptions-toggle aria-expanded="${subscriptionsExpanded}" aria-controls="subscription-list">${subscriptionsExpanded?'收起列表':'查看列表'}</button></header>
     <div class="schedule-actions subscription-group-actions"><span class="schedule-state">${availableSubscriptions.some(task=>task.enabled)?'已启用':'已暂停'}</span><button type="button" data-subscription-action="${availableSubscriptions.some(task=>task.enabled)?'disable':'enable'}" ${!availableSubscriptions.length?'disabled':''}>${availableSubscriptions.some(task=>task.enabled)?'暂停':'启用'}</button><button type="button" data-subscription-action="run" ${!availableSubscriptions.length||availableSubscriptions.every(task=>['running','submitted'].includes(task.last_status))?'disabled':''}>立即更新</button><button type="button" data-subscription-timing>设置</button></div>
     <div data-subscription-form-host>${scheduleDraft?.kind==='subscription'?scheduleFormMarkup():''}</div>
     <div id="subscription-list" ${subscriptionsExpanded?'':'hidden'}>${subscriptions.map(renderTask).join('')||'<p class="field-help">还没有订阅。可添加收藏集或 UP 主全部视频。</p>'}</div>
   </section>
 </div>`;
}
function subscriptionSourceMarkup(task){
 const info=task.config.sourceInfo,kind=task.config.sourceKind||info?.kind,uploader=kind==='uploader';
 const ownerId=String(info?.ownerId||(uploader?task.config.input.match(/^(?:https?:\/\/space\.bilibili\.com\/)?([1-9]\d*)(?:[/?#]|$)/i)?.[1]:'')||'');
 const owner=info?.ownerName||(/^[1-9]\d*$/.test(ownerId)?'UID '+ownerId:'UP 主待确认');
 const sourceUrl=uploader&&/^[1-9]\d*$/.test(ownerId)?`https://space.bilibili.com/${ownerId}/upload/video`:task.config.input;
 return `<p class="subscription-details"><span>${uploader?'UP 主全部视频':kind==='favorite'?'收藏夹':'合集'}</span><span>UP 主：${/^[1-9]\d*$/.test(ownerId)?`<a href="https://space.bilibili.com/${ownerId}" target="_blank" rel="noopener noreferrer">${esc(owner)}</a>`:esc(owner)}</span>${Number.isFinite(info?.count)?`<span>${info.count} 个${uploader?'投稿（筛选前）':'视频'}</span>`:''}</p><p class="schedule-source"><a href="${esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">${uploader?'查看全部投稿':'查看收藏集'}</a>${task.name!==scheduleKinds.subscription.name&&task.name!==info?.title?`<span> · ${esc(task.name)}</span>`:''}</p>${uploader?'<p class="field-help">检查全部公开投稿，仅导入符合 nicokara 过滤规则的资源。</p>':''}${task.config.sourceUnavailable?'<p class="field-help" role="alert">来源不存在或已删除，已停止自动更新。可点击旁边的“删除订阅”移除；已导入的歌曲和资源会保留。</p>':task.config.sourceInfoPending?'<p class="field-help" role="status">已保存，正在后台读取来源信息。</p>':task.config.sourceInfoError?'<p class="field-help">暂时无法读取来源信息，下次更新时重试。</p>':''}`;
}
function subscriptionInputMarkup(){
 const inputs=scheduleDraft.collectionInputs||[scheduleDraft.config.input||''];
 return `<div class="schedule-wide subscription-inputs">${inputs.map((input,index)=>`<div class="subscription-input-row"><label>收藏集链接／UP 主 UID ${inputs.length>1?index+1:''}<input name="input" required maxlength="2000" value="${esc(input)}" placeholder="收藏夹、合集、UP 主空间链接或 UID" aria-describedby="subscription-input-help" autocomplete="off"></label>${!scheduleDraft.id&&inputs.length>1?`<button type="button" data-subscription-remove="${index}" aria-label="移除第 ${index+1} 条来源">×</button>`:''}</div>`).join('')}<small class="field-help" id="subscription-input-help">输入 UP 主 UID 或空间链接，可订阅其全部公开投稿；后续按 nicokara 规则筛选。</small>${!scheduleDraft.id?`<button type="button" data-subscription-add ${inputs.length>=20?'disabled':''}>添加来源</button><small class="field-help">一次最多添加 20 个订阅，可混合填写收藏集和 UP 主。</small>`:''}</div>`;
}
function scheduleFormMarkup(){
 if(!scheduleDraft)return '';
 const {kind,config}=scheduleDraft;
 return `<form class="schedule-form" data-schedule-form><h3>${scheduleDraft.sharedTiming?'订阅更新设置':scheduleDraft.id?'任务设置':'添加订阅'}</h3><div class="schedule-fields">${kind==='subscription'?'':`<label>任务名称<input name="name" required maxlength="80" value="${esc(scheduleDraft.name)}" autocomplete="off"></label>`}${kind==='metadata'?`<label>更新来源<select name="source" ${scheduleDraft.id?'disabled':''}>${Object.entries(scheduleSources).map(([value,name])=>`<option value="${value}" ${config.source===value?'selected':''}>${name}</option>`).join('')}</select></label>`:kind==='subscription'&&!scheduleDraft.sharedTiming?subscriptionInputMarkup():''}${kind!=='subscription'||scheduleDraft.sharedTiming?`<label>频率<select name="cadence">${[['daily','每天'],['weekly','每周']].map(([value,label])=>`<option value="${value}" ${config.cadence===value?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-weekday ${config.cadence==='weekly'?'':'hidden'}>星期<select name="weekday">${scheduleWeekdays.map((label,index)=>`<option value="${index}" ${Number(config.weekday)===index?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-time ${config.cadence==='hourly'?'hidden':''}>北京时间<input name="time" type="time" required value="${config.time}"></label>`:`<p class="schedule-wide field-help">所有订阅统一在 ${esc(scheduleFrequency(config))} 更新，可在栏目顶部修改。</p>`}</div><p class="resource-muted">${kind==='scan'?'检查资源是否可用，并刷新评分。':kind==='metadata'?'更新歌曲资料，保留手动修改。':'仅导入符合 nicokara 过滤规则的新资源，已有资源会跳过。'}</p><div class="schedule-actions"><button type="submit" ${scheduleBusy?'disabled':''}>${scheduleBusy?'正在保存…':'保存设置'}</button><button type="button" data-schedule-cancel>取消</button></div></form>`;
}
async function refreshScheduledTasks(){
 if(!cloud.getSchedules||!currentUser||scheduleLoading||!document.querySelector('[data-schedule-list-host]'))return;
 scheduleLoading=true;
 try{const result=await cloud.getSchedules();scheduledTasks=result.tasks||[];subscriptionTiming=result.subscriptionTiming||scheduledTasks.find(task=>task.kind==='subscription')?.config||subscriptionTiming;scheduleLoaded=true;scheduleError='';}catch(error){scheduleError=error.message;}finally{scheduleLoading=false;}
 const host=document.querySelector('[data-schedule-list-host]');
 if(host){
  const selector=scheduleDraft?.kind==='subscription'?'[data-subscription-form-host]':'[data-schedule-form-host]';
  const form=scheduleDraft&&host.querySelector(selector),focused=document.activeElement,restoreFocus=form?.contains(focused);
  host.innerHTML=scheduleListMarkup();
  if(form)host.querySelector(selector)?.replaceWith(form);
  bindScheduleList();bindScheduleForm();
  if(restoreFocus&&focused.isConnected)focused.focus({preventScroll:true});
 }
}
function scheduleNotice(message){const notice=document.querySelector('[data-schedule-notice]');if(notice)notice.textContent=message;}
function showScheduleForm(){const standard=document.querySelector('[data-schedule-form-host]'),subscription=document.querySelector('[data-subscription-form-host]');if(standard)standard.innerHTML='';if(subscription)subscription.innerHTML='';const host=scheduleDraft?.kind==='subscription'?subscription:standard;if(host){host.innerHTML=scheduleFormMarkup();bindScheduleForm();host.querySelector('input')?.focus();}}
function bindScheduledTasks(){
 const panel=document.querySelector('.scheduled-tasks-panel');if(!panel)return;

 bindScheduleList();bindScheduleForm();void refreshScheduledTasks();
}
function bindScheduleList(){
 document.querySelector('[data-subscriptions-toggle]')?.addEventListener('click',event=>{subscriptionsExpanded=!subscriptionsExpanded;document.getElementById('subscription-list').hidden=!subscriptionsExpanded;event.currentTarget.setAttribute('aria-expanded',String(subscriptionsExpanded));event.currentTarget.textContent=subscriptionsExpanded?'收起列表':'查看列表';});
 document.querySelectorAll('[data-subscription-action]').forEach(button=>button.onclick=async()=>{if(scheduleBusy)return;scheduleBusy=true;button.disabled=true;try{await cloud.controlSubscriptions(button.dataset.subscriptionAction);scheduleNotice(button.dataset.subscriptionAction==='run'?'已请求更新全部订阅。':'全部订阅状态已更新。');void refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;button.disabled=false;}});
 document.querySelectorAll('[data-schedule-new]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;const kind=button.dataset.scheduleNew,source=button.dataset.scheduleSource||'bandori';scheduleDraft={kind,name:kind==='metadata'?scheduleSources[source]:scheduleKinds[kind].name,config:{...(kind==='subscription'?subscriptionTiming:{cadence:'weekly',weekday:1,time:'03:00'}),source,input:''}};showScheduleForm();});
 document.querySelector('[data-subscription-timing]')?.addEventListener('click',()=>{if(scheduleBusy)return;scheduleDraft={sharedTiming:true,kind:'subscription',name:'订阅收藏集更新',config:{...subscriptionTiming}};showScheduleForm();});
 document.querySelectorAll('[data-schedule-edit]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;scheduleDraft=structuredClone(scheduledTasks.find(task=>task.id===button.dataset.scheduleEdit));showScheduleForm();});
 document.querySelectorAll('[data-schedule-action]').forEach(button=>button.onclick=async()=>{
  if(scheduleBusy)return;
  if(button.dataset.scheduleAction==='delete'){
   const task=scheduledTasks.find(task=>task.id===button.dataset.scheduleId);
   if(!window.confirm(`删除订阅「${task?.config.sourceInfo?.title||task?.name||'此订阅'}」？已导入的歌曲和资源会保留。`))return;
  }
  scheduleBusy=true;button.disabled=true;
  try{await cloud.controlSchedule(button.dataset.scheduleId,button.dataset.scheduleAction);scheduleNotice(button.dataset.scheduleAction==='run'?'已请求执行，进度将自动更新。':button.dataset.scheduleAction==='delete'?'订阅已删除，已导入的歌曲和资源已保留。':'定时任务已更新。');void refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;button.disabled=false;}
 });
}
function bindScheduleForm(){
 const form=document.querySelector('[data-schedule-form]');if(!form)return;
 const readDraft=()=>{const values=new FormData(form);return {...scheduleDraft,collectionInputs:values.getAll('input').map(value=>String(value).trim()),name:String(values.get('name')||scheduleDraft.name||''),config:{...scheduleDraft.config,cadence:String(values.get('cadence')||scheduleDraft.config.cadence),time:String(values.get('time')||scheduleDraft.config.time),weekday:values.has('weekday')?Number(values.get('weekday')):scheduleDraft.config.weekday,source:String(values.get('source')||scheduleDraft.config.source||''),input:String(values.get('input')||'')}};};
 const add=form.querySelector('[data-subscription-add]');if(add)add.onclick=()=>{if(scheduleBusy)return;scheduleDraft=readDraft();if(scheduleDraft.collectionInputs.length>=20)return;scheduleDraft.collectionInputs.push('');showScheduleForm();[...document.querySelectorAll('[data-schedule-form] [name=input]')].at(-1)?.focus();};
 form.querySelectorAll('[data-subscription-remove]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;scheduleDraft=readDraft();scheduleDraft.collectionInputs.splice(Number(button.dataset.subscriptionRemove),1);showScheduleForm();});
 form.oninput=event=>{if(event.target.name!=="source")scheduleDraft=readDraft();};
 const sourceSelect=form.querySelector('[name=source]');if(sourceSelect)sourceSelect.onchange=()=>{const previous=scheduleDraft.config.source,automaticName=scheduleDraft.name===scheduleSources[previous]||scheduleDraft.name===scheduleKinds.metadata.name;scheduleDraft=readDraft();if(automaticName){scheduleDraft.name=scheduleSources[scheduleDraft.config.source];form.querySelector('[name=name]').value=scheduleDraft.name;}};
 const cadenceSelect=form.querySelector('[name=cadence]');if(cadenceSelect)cadenceSelect.onchange=()=>{scheduleDraft=readDraft();form.querySelector('[data-schedule-weekday]').hidden=scheduleDraft.config.cadence!=='weekly';form.querySelector('[data-schedule-time]').hidden=scheduleDraft.config.cadence==='hourly';};
 form.querySelector('[data-schedule-cancel]').onclick=()=>{if(scheduleBusy)return;scheduleDraft=null;showScheduleForm();};
 form.onsubmit=async event=>{
  event.preventDefault();if(scheduleBusy)return;
  scheduleDraft=readDraft();scheduleBusy=true;form.querySelector('[type=submit]').disabled=true;
  try{
   if(scheduleDraft.kind==='subscription'&&!scheduleDraft.id&&!scheduleDraft.sharedTiming){
    const inputs=[...new Set(scheduleDraft.collectionInputs)],pending=[],errors=[];let saved=0;
    for(const input of inputs){try{await cloud.saveSchedule({...scheduleDraft,collectionInputs:undefined,config:{...scheduleDraft.config,input}});saved++;}catch(error){pending.push(input);errors.push(error.message);}}
    if(pending.length){scheduleDraft.collectionInputs=pending;scheduleNotice(`已保存 ${saved} 个，${pending.length} 个未保存，请检查后重试。 ${[...new Set(errors)].join('；')}`);}
    else{scheduleDraft=null;scheduleNotice(`已加入 ${saved} 个订阅，来源信息将在后台读取。`);}
   }else{
    await cloud.saveSchedule(scheduleDraft);
    scheduleDraft=null;scheduleNotice('定时任务已保存。');
   }
   showScheduleForm();void refreshScheduledTasks();
  }catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;if(scheduleDraft)showScheduleForm();}
 };
}
