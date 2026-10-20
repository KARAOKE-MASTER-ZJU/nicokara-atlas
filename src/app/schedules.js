let scheduledTasks=[],scheduleLoading=false,scheduleLoaded=false,scheduleError='',scheduleDraft=null,scheduleBusy=false;
let subscriptionTiming={cadence:'daily',time:'05:00',weekday:1};
let subscriptionsExpanded=false;
const scheduleKinds={scan:{name:'资源有效性扫描'},metadata:{name:'数据库更新'},subscription:{name:'订阅收藏集更新'}};
const scheduleSources={bandori:'BanG Dream! 歌曲数据库同步',llfans:'Love Live! 数据库更新',fuji:'アイドルマスター数据库更新'};
function scheduleTaskLabel(task){return task.kind==='metadata'?scheduleSources[task.config.source]:scheduleKinds[task.kind]?.name||'定时任务';}
function scheduleTaskOrder(task){return task.kind==='scan'?0:task.kind==='metadata'?1+Math.max(0,Object.keys(scheduleSources).indexOf(task.config.source)):4;}
const scheduleWeekdays=['周日','周一','周二','周三','周四','周五','周六'];
function scheduleDate(value){return value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'尚未执行';}
function scheduleFrequency(config){return config.cadence==='hourly'?'每小时整点':(config.cadence==='weekly'?scheduleWeekdays[config.weekday]:'每天')+' '+config.time;}
function scheduledTasksPanel(){
 return `<section class="scheduled-tasks-panel" aria-labelledby="scheduled-tasks-title"><header class="schedule-heading"><div><h2 id="scheduled-tasks-title">定时任务</h2></div></header><div data-schedule-form-host>${scheduleDraft?.kind==='subscription'?'':scheduleFormMarkup()}</div><div data-schedule-list-host>${scheduleListMarkup()}</div><p class="schedule-notice" data-schedule-notice role="status"></p></section>`;
}
function scheduleListMarkup(){
 if(scheduleError)return `<p class="schedule-error" role="alert">${esc(scheduleError)}</p>`;
 if(!scheduleLoaded)return '<p class="resource-muted">正在读取定时任务…</p>';

 const renderTask=task=>{
  const busy=['running','submitted'].includes(task.last_status),status=task.config.sourceUnavailable?'来源已失效 · 已停止更新':({running:'正在执行',submitted:'后台处理中',completed:'已结束',failed:'执行失败',cancelled:'已中断'})[task.last_status]||'尚未执行';
  return `<article class="schedule-card${task.kind==='subscription'?' subscription-row':''}"><div class="schedule-card-heading"><div><strong>${esc(task.kind==='subscription'?(task.config.sourceInfo?.title||task.name):task.name)}</strong></div>${task.kind==='subscription'?'':`<span class="schedule-state ${task.enabled?'is-enabled':''}">${task.enabled?'已启用':'已暂停'}</span>`}</div>${task.kind==='subscription'?subscriptionSourceMarkup(task):''}${task.kind==='subscription'?`<p class="subscription-last-run">${task.last_run_at?'最近更新：'+scheduleDate(task.last_run_at)+' · '+status:'尚未更新'}</p>`:`<dl class="schedule-times"><div><dt>执行频率</dt><dd>${esc(scheduleFrequency(task.config))}</dd></div><div><dt>下次执行</dt><dd>${task.enabled?scheduleDate(task.next_run_at):'暂停中'}</dd></div><div><dt>最近执行</dt><dd>${task.last_run_at?scheduleDate(task.last_run_at)+' · '+status:'尚未执行'}</dd></div></dl>`}${task.last_result?.summary?`<p class="schedule-result" ${task.last_status==='failed'?'role="alert"':''}>${esc(task.last_result.summary)}</p>`:''}${task.kind==='subscription'?'':`<div class="schedule-actions"><button type="button" data-schedule-action="${task.enabled?'disable':'enable'}" data-schedule-id="${esc(task.id)}">${task.enabled?'暂停':'启用'}</button><button type="button" data-schedule-action="run" data-schedule-id="${esc(task.id)}" ${busy?'disabled':''}>立即执行</button><button type="button" data-schedule-edit="${esc(task.id)}" ${busy?'disabled':''}>编辑</button>${task.kind==='subscription'?`<button type="button" data-schedule-action="delete" data-schedule-id="${esc(task.id)}" ${busy?'disabled':''}>删除</button>`:''}</div>`}</article>`;
 };
 const fixed=scheduledTasks.filter(task=>task.kind!=='subscription').sort((a,b)=>scheduleTaskOrder(a)-scheduleTaskOrder(b));
 const subscriptions=scheduledTasks.filter(task=>task.kind==='subscription');
 const availableSubscriptions=subscriptions.filter(task=>!task.config.sourceUnavailable);
 return `<div class="schedule-list">${fixed.map(renderTask).join('')}${`<section class="schedule-subscriptions" aria-label="订阅收藏集更新"><header class="subscription-group-heading"><h3>订阅收藏集更新</h3><span>${subscriptions.length} 个收藏集 · ${esc(scheduleFrequency(subscriptionTiming))}</span><button type="button" data-schedule-new="subscription">加入收藏集</button><button type="button" data-subscriptions-toggle aria-expanded="${subscriptionsExpanded}" aria-controls="subscription-list">${subscriptionsExpanded?'收起收藏集':'展开收藏集'}</button></header><div class="schedule-actions subscription-group-actions"><span class="schedule-state">${availableSubscriptions.some(task=>task.enabled)?'已启用':'已暂停'}</span><button type="button" data-subscription-action="${availableSubscriptions.some(task=>task.enabled)?'disable':'enable'}" ${!availableSubscriptions.length?'disabled':''}>${availableSubscriptions.some(task=>task.enabled)?'暂停':'启用'}</button><button type="button" data-subscription-action="run" ${!availableSubscriptions.length||availableSubscriptions.every(task=>['running','submitted'].includes(task.last_status))?'disabled':''}>立即更新</button><button type="button" data-subscription-timing>编辑</button></div><div data-subscription-form-host>${scheduleDraft?.kind==='subscription'?scheduleFormMarkup():''}</div><div id="subscription-list" ${subscriptionsExpanded?'':'hidden'}>${subscriptions.map(renderTask).join('')||'<p class="field-help">还没有订阅收藏集。</p>'}</div></section>`}</div>`;
}
function subscriptionSourceMarkup(task){
 const info=task.config.sourceInfo,ownerId=String(info?.ownerId||'');
 const owner=info?.ownerName||(/^[1-9]\d*$/.test(ownerId)?'UID '+ownerId:'UP 主信息待解析');
 return `<p class="subscription-details"><span>${info?.kind==='favorite'?'收藏夹':'合集'}</span><span>UP 主：${/^[1-9]\d*$/.test(ownerId)?`<a href="https://space.bilibili.com/${ownerId}" target="_blank" rel="noopener noreferrer">${esc(owner)}</a>`:esc(owner)}</span>${Number.isFinite(info?.count)?`<span>${info.count} 个视频</span>`:''}</p><p class="schedule-source"><a href="${esc(task.config.input)}" target="_blank" rel="noopener noreferrer">查看收藏集</a>${task.name!==scheduleKinds.subscription.name&&task.name!==info?.title?`<span> · ${esc(task.name)}</span>`:''}</p>${task.config.sourceUnavailable?'<p class="field-help" role="alert">来源不存在或已删除，已停止自动更新。可在“编辑”中移除该订阅；已导入资源保留。</p>':task.config.sourceInfoError?'<p class="field-help">来源信息暂未完整解析，将在下次更新时重试。</p>':''}`;
}
function subscriptionInputMarkup(){
 const inputs=scheduleDraft.collectionInputs||[scheduleDraft.config.input||''];
 return `<div class="schedule-wide subscription-inputs">${inputs.map((input,index)=>`<div class="subscription-input-row"><label>收藏夹／合集链接 ${inputs.length>1?index+1:''}<input name="input" required maxlength="2000" value="${esc(input)}" placeholder="粘贴 Bilibili 收藏夹或合集完整链接" autocomplete="off"></label>${!scheduleDraft.id&&inputs.length>1?`<button type="button" data-subscription-remove="${index}" aria-label="移除第 ${index+1} 条链接">×</button>`:''}</div>`).join('')}${!scheduleDraft.id?`<button type="button" data-subscription-add ${inputs.length>=20?'disabled':''}>＋ 添加一条收藏集链接</button><small class="field-help">最多一次添加 20 个，按下方频率分别更新。</small>`:''}</div>`;
}
function subscriptionManagementMarkup(){
 return `<fieldset class="schedule-wide subscription-management"><legend>收藏集列表</legend><p class="field-help">勾选要移除的订阅；已导入的歌曲和资源会保留。</p>${scheduledTasks.filter(task=>task.kind==='subscription').map(task=>`<label class="subscription-remove-option"><input type="checkbox" name="removeSubscription" value="${esc(task.id)}" ${(scheduleDraft.removeIds||[]).includes(task.id)?'checked':''} ${['running','submitted'].includes(task.last_status)?'disabled':''}><span>${esc(task.config.sourceInfo?.title||task.name)}</span></label>`).join('')}</fieldset>`;
}
function scheduleFormMarkup(){
 if(!scheduleDraft)return '';
 const {kind,config}=scheduleDraft;
 return `<form class="schedule-form" data-schedule-form><h3>${scheduleDraft.id?'编辑':'添加'}${esc(scheduleTaskLabel(scheduleDraft))}</h3><div class="schedule-fields">${kind==='subscription'?'':`<label>任务名称<input name="name" required maxlength="80" value="${esc(scheduleDraft.name)}" autocomplete="off"></label>`}${kind==='metadata'?`<label>更新来源<select name="source" ${scheduleDraft.id?'disabled':''}>${Object.entries(scheduleSources).map(([value,name])=>`<option value="${value}" ${config.source===value?'selected':''}>${name}</option>`).join('')}</select></label>`:kind==='subscription'&&!scheduleDraft.sharedTiming?subscriptionInputMarkup():scheduleDraft.manageSubscriptions?subscriptionManagementMarkup():''}${kind!=='subscription'||scheduleDraft.sharedTiming?`<label>执行频率<select name="cadence">${[['daily','每天'],['weekly','每周']].map(([value,label])=>`<option value="${value}" ${config.cadence===value?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-weekday ${config.cadence==='weekly'?'':'hidden'}>星期<select name="weekday">${scheduleWeekdays.map((label,index)=>`<option value="${index}" ${Number(config.weekday)===index?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-time ${config.cadence==='hourly'?'hidden':''}>北京时间<input name="time" type="time" required value="${config.time}"></label>`:`<p class="schedule-wide field-help">所有收藏集统一在 ${esc(scheduleFrequency(config))} 更新，可在栏目顶部修改。</p>`}</div><p class="resource-muted">${kind==='scan'?'检查曲库中的 Bilibili 资源并更新有效性状态。':kind==='metadata'?'按已确认的收录规则更新曲库，保留人工修改。':'已有资源不会重复录入；匹配不确定的资源进入待手动核对。'}</p><div class="schedule-actions"><button type="submit" ${scheduleBusy?'disabled':''}>${scheduleBusy?'正在保存…':'保存任务'}</button><button type="button" data-schedule-cancel>取消</button></div></form>`;
}
async function refreshScheduledTasks(){
 if(!cloud.getSchedules||!currentUser||scheduleLoading||!document.querySelector('[data-schedule-list-host]'))return;
 scheduleLoading=true;
 try{const result=await cloud.getSchedules();scheduledTasks=result.tasks||[];subscriptionTiming=result.subscriptionTiming||scheduledTasks.find(task=>task.kind==='subscription')?.config||subscriptionTiming;scheduleLoaded=true;scheduleError='';}catch(error){scheduleError=error.message;}finally{scheduleLoading=false;}
 const host=document.querySelector('[data-schedule-list-host]');if(host){host.innerHTML=scheduleListMarkup();bindScheduleList();bindScheduleForm();}
}
function scheduleNotice(message){const notice=document.querySelector('[data-schedule-notice]');if(notice)notice.textContent=message;}
function showScheduleForm(){const standard=document.querySelector('[data-schedule-form-host]'),subscription=document.querySelector('[data-subscription-form-host]');if(standard)standard.innerHTML='';if(subscription)subscription.innerHTML='';const host=scheduleDraft?.kind==='subscription'?subscription:standard;if(host){host.innerHTML=scheduleFormMarkup();bindScheduleForm();host.querySelector('input')?.focus();}}
function bindScheduledTasks(){
 const panel=document.querySelector('.scheduled-tasks-panel');if(!panel)return;

 bindScheduleList();bindScheduleForm();void refreshScheduledTasks();
}
function bindScheduleList(){
 document.querySelector('[data-subscriptions-toggle]')?.addEventListener('click',event=>{subscriptionsExpanded=!subscriptionsExpanded;document.getElementById('subscription-list').hidden=!subscriptionsExpanded;event.currentTarget.setAttribute('aria-expanded',String(subscriptionsExpanded));event.currentTarget.textContent=subscriptionsExpanded?'收起收藏集':'展开收藏集';});
 document.querySelectorAll('[data-subscription-action]').forEach(button=>button.onclick=async()=>{if(scheduleBusy)return;scheduleBusy=true;button.disabled=true;try{await cloud.controlSubscriptions(button.dataset.subscriptionAction);scheduleNotice(button.dataset.subscriptionAction==='run'?'已请求更新全部收藏集。':'全部收藏集状态已更新。');await refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;button.disabled=false;}});
 document.querySelectorAll('[data-schedule-new]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;const kind=button.dataset.scheduleNew,source=button.dataset.scheduleSource||'bandori';scheduleDraft={kind,name:kind==='metadata'?scheduleSources[source]:scheduleKinds[kind].name,config:{...(kind==='subscription'?subscriptionTiming:{cadence:'weekly',weekday:1,time:'03:00'}),source,input:''}};showScheduleForm();});
 document.querySelector('[data-subscription-timing]')?.addEventListener('click',()=>{if(scheduleBusy)return;scheduleDraft={sharedTiming:true,manageSubscriptions:true,kind:'subscription',name:'订阅收藏集更新',config:{...subscriptionTiming}};showScheduleForm();});
 document.querySelectorAll('[data-schedule-edit]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;scheduleDraft=structuredClone(scheduledTasks.find(task=>task.id===button.dataset.scheduleEdit));showScheduleForm();});
 document.querySelectorAll('[data-schedule-action]').forEach(button=>button.onclick=async()=>{
  if(scheduleBusy)return;
  if(button.dataset.scheduleAction==='delete'&&!window.confirm('删除此定时配置？已加入队列的任务不受影响。'))return;
  scheduleBusy=true;button.disabled=true;
  try{await cloud.controlSchedule(button.dataset.scheduleId,button.dataset.scheduleAction);scheduleNotice(button.dataset.scheduleAction==='run'?'已请求执行，进度将自动更新。':'定时任务已更新。');await refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;button.disabled=false;}
 });
}
function bindScheduleForm(){
 const form=document.querySelector('[data-schedule-form]');if(!form)return;
 const readDraft=()=>{const values=new FormData(form);return {...scheduleDraft,removeIds:values.getAll('removeSubscription').map(String),collectionInputs:values.getAll('input').map(value=>String(value).trim()),name:String(values.get('name')||scheduleDraft.name||''),config:{...scheduleDraft.config,cadence:String(values.get('cadence')||scheduleDraft.config.cadence),time:String(values.get('time')||scheduleDraft.config.time),weekday:values.has('weekday')?Number(values.get('weekday')):scheduleDraft.config.weekday,source:String(values.get('source')||scheduleDraft.config.source||''),input:String(values.get('input')||'')}};};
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
    else{scheduleDraft=null;scheduleNotice(`已加入 ${saved} 个收藏集。`);}
   }else{
    await cloud.saveSchedule(scheduleDraft);
    if(scheduleDraft.manageSubscriptions){const failed=[];for(const id of scheduleDraft.removeIds){try{await cloud.controlSchedule(id,'delete');}catch(error){failed.push(id);scheduleNotice(error.message);}}if(failed.length){scheduleDraft.removeIds=failed;await refreshScheduledTasks();showScheduleForm();return;}}
    scheduleDraft=null;scheduleNotice('定时任务已保存。');
   }
   showScheduleForm();await refreshScheduledTasks();
  }catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;if(scheduleDraft)showScheduleForm();}
 };
}
