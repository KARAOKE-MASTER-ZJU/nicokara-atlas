let scheduledTasks=[],scheduleLoading=false,scheduleLoaded=false,scheduleError='',scheduleDraft=null,scheduleBusy=false;
const scheduleKinds={scan:{name:'资源有效性扫描'},metadata:{name:'数据库更新'},subscription:{name:'订阅收藏集更新'}};
const scheduleSources={bandori:'BanG Dream! 数据库更新',llfans:'Love Live! 数据库更新',fuji:'アイドルマスター数据库更新'};
function scheduleTaskLabel(task){return task.kind==='metadata'?scheduleSources[task.config.source]:scheduleKinds[task.kind]?.name||'定时任务';}
function scheduleTaskOrder(task){return task.kind==='scan'?0:task.kind==='metadata'?1+Math.max(0,Object.keys(scheduleSources).indexOf(task.config.source)):4;}
const scheduleWeekdays=['周日','周一','周二','周三','周四','周五','周六'];
function scheduleDate(value){return value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'尚未执行';}
function scheduleFrequency(config){return config.cadence==='hourly'?'每小时整点':(config.cadence==='weekly'?scheduleWeekdays[config.weekday]:'每天')+' '+config.time;}
function scheduledTasksPanel(){
 return `<section class="scheduled-tasks-panel" aria-labelledby="scheduled-tasks-title"><header class="schedule-heading"><div><h2 id="scheduled-tasks-title">定时任务</h2><p>按北京时间执行，关闭网页后仍会运行。</p></div><button type="button" data-schedule-refresh>刷新</button></header><div class="schedule-create-list"><div class="schedule-create-row"><h3>资源有效性扫描</h3><div class="schedule-create-actions"><button type="button" data-schedule-new="scan">添加扫描任务</button></div></div><div class="schedule-create-row"><h3>数据库更新</h3><div class="schedule-create-actions">${Object.entries(scheduleSources).map(([source,name])=>`<button type="button" data-schedule-new="metadata" data-schedule-source="${source}">${name}</button>`).join('')}</div></div><div class="schedule-create-row"><h3>订阅收藏集更新</h3><div class="schedule-create-actions"><button type="button" data-schedule-new="subscription">加入收藏集</button></div></div></div><div data-schedule-form-host>${scheduleFormMarkup()}</div><div data-schedule-list-host>${scheduleListMarkup()}</div><p class="schedule-notice" data-schedule-notice role="status"></p></section>`;
}
function scheduleListMarkup(){
 if(scheduleError)return `<p class="schedule-error" role="alert">${esc(scheduleError)}</p>`;
 if(!scheduleLoaded)return '<p class="resource-muted">正在读取定时任务…</p>';
 if(!scheduledTasks.length)return '<p class="resource-muted">暂无定时任务，可从上方添加。</p>';
 return `<div class="schedule-list">${[...scheduledTasks].sort((a,b)=>scheduleTaskOrder(a)-scheduleTaskOrder(b)).map(task=>{
  const busy=['running','submitted'].includes(task.last_status),status=({running:'正在执行',submitted:'后台处理中',completed:'已结束',failed:'执行失败',cancelled:'已中断'})[task.last_status]||'尚未执行';
  return `<article class="schedule-card"><div class="schedule-card-heading"><div><strong>${esc(task.name)}</strong>${task.name===scheduleTaskLabel(task)?'':`<small>${esc(scheduleTaskLabel(task))}</small>`}</div><span class="schedule-state ${task.enabled?'is-enabled':''}">${task.enabled?'已启用':'已暂停'}</span></div>${task.kind==='subscription'?`<p class="schedule-source">${esc(task.config.input)}</p>`:''}<dl class="schedule-times"><div><dt>执行频率</dt><dd>${esc(scheduleFrequency(task.config))}</dd></div><div><dt>下次执行</dt><dd>${task.enabled?scheduleDate(task.next_run_at):'暂停中'}</dd></div><div><dt>最近执行</dt><dd>${task.last_run_at?scheduleDate(task.last_run_at)+' · '+status:'尚未执行'}</dd></div></dl>${task.last_result?.summary?`<p class="schedule-result" ${task.last_status==='failed'?'role="alert"':''}>${esc(task.last_result.summary)}</p>`:''}<div class="schedule-actions"><button type="button" data-schedule-action="${task.enabled?'disable':'enable'}" data-schedule-id="${esc(task.id)}">${task.enabled?'暂停':'启用'}</button><button type="button" data-schedule-action="run" data-schedule-id="${esc(task.id)}" ${busy?'disabled':''}>立即执行</button><button type="button" data-schedule-edit="${esc(task.id)}" ${busy?'disabled':''}>编辑</button><button type="button" data-schedule-action="delete" data-schedule-id="${esc(task.id)}" ${busy?'disabled':''}>删除</button></div></article>`;
 }).join('')}</div>`;
}
function scheduleFormMarkup(){
 if(!scheduleDraft)return '';
 const {kind,config}=scheduleDraft;
 return `<form class="schedule-form" data-schedule-form><h3>${scheduleDraft.id?'编辑':'添加'}${esc(scheduleTaskLabel(scheduleDraft))}</h3><div class="schedule-fields"><label>任务名称<input name="name" required maxlength="80" value="${esc(scheduleDraft.name)}" autocomplete="off"></label>${kind==='metadata'?`<label>更新来源<select name="source">${Object.entries(scheduleSources).map(([value,name])=>`<option value="${value}" ${config.source===value?'selected':''}>${name}</option>`).join('')}</select></label>`:kind==='subscription'?`<label class="schedule-wide">收藏夹／合集链接<input name="input" required maxlength="2000" value="${esc(config.input||'')}" placeholder="粘贴 Bilibili 收藏夹或合集完整链接" autocomplete="off"></label>`:''}<label>执行频率<select name="cadence">${[['hourly','每小时'],['daily','每天'],['weekly','每周']].map(([value,label])=>`<option value="${value}" ${config.cadence===value?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-weekday ${config.cadence==='weekly'?'':'hidden'}>星期<select name="weekday">${scheduleWeekdays.map((label,index)=>`<option value="${index}" ${Number(config.weekday)===index?'selected':''}>${label}</option>`).join('')}</select></label><label data-schedule-time ${config.cadence==='hourly'?'hidden':''}>北京时间<input name="time" type="time" required value="${config.time}"></label></div><p class="resource-muted">${kind==='scan'?'检查曲库中的 Bilibili 资源并更新有效性状态。':kind==='metadata'?'按已确认的收录规则更新曲库，保留人工修改。':'已有资源不会重复录入；匹配不确定的资源进入待手动核对。'}</p><div class="schedule-actions"><button type="submit" ${scheduleBusy?'disabled':''}>${scheduleBusy?'正在保存…':'保存任务'}</button><button type="button" data-schedule-cancel>取消</button></div></form>`;
}
async function refreshScheduledTasks(){
 if(!cloud.getSchedules||!currentUser||scheduleLoading||!document.querySelector('[data-schedule-list-host]'))return;
 scheduleLoading=true;
 try{const result=await cloud.getSchedules();scheduledTasks=result.tasks||[];scheduleLoaded=true;scheduleError='';}catch(error){scheduleError=error.message;}finally{scheduleLoading=false;}
 const host=document.querySelector('[data-schedule-list-host]');if(host){host.innerHTML=scheduleListMarkup();bindScheduleList();}
}
function scheduleNotice(message){const notice=document.querySelector('[data-schedule-notice]');if(notice)notice.textContent=message;}
function showScheduleForm(){const host=document.querySelector('[data-schedule-form-host]');if(host){host.innerHTML=scheduleFormMarkup();bindScheduleForm();host.querySelector('input')?.focus();}}
function bindScheduledTasks(){
 const panel=document.querySelector('.scheduled-tasks-panel');if(!panel)return;
 panel.querySelectorAll('[data-schedule-new]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;const kind=button.dataset.scheduleNew,source=button.dataset.scheduleSource||'bandori';scheduleDraft={kind,name:kind==='metadata'?scheduleSources[source]:scheduleKinds[kind].name,config:{cadence:'weekly',weekday:1,time:'03:00',source,input:''}};showScheduleForm();});
 panel.querySelector('[data-schedule-refresh]').onclick=()=>void refreshScheduledTasks();
 bindScheduleList();bindScheduleForm();void refreshScheduledTasks();
}
function bindScheduleList(){
 document.querySelectorAll('[data-schedule-edit]').forEach(button=>button.onclick=()=>{if(scheduleBusy)return;scheduleDraft=structuredClone(scheduledTasks.find(task=>task.id===button.dataset.scheduleEdit));showScheduleForm();});
 document.querySelectorAll('[data-schedule-action]').forEach(button=>button.onclick=async()=>{
  if(scheduleBusy)return;
  if(button.dataset.scheduleAction==='delete'&&!window.confirm('删除此定时配置？已加入队列的任务不受影响。'))return;
  scheduleBusy=true;button.disabled=true;
  try{await cloud.controlSchedule(button.dataset.scheduleId,button.dataset.scheduleAction);scheduleNotice(button.dataset.scheduleAction==='run'?'已请求执行，请稍后刷新查看进度。':'定时任务已更新。');await refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;button.disabled=false;}
 });
}
function bindScheduleForm(){
 const form=document.querySelector('[data-schedule-form]');if(!form)return;
 const readDraft=()=>{const values=new FormData(form);return {...scheduleDraft,name:String(values.get('name')||''),config:{...scheduleDraft.config,cadence:String(values.get('cadence')),time:String(values.get('time')),weekday:Number(values.get('weekday')),source:String(values.get('source')||scheduleDraft.config.source||''),input:String(values.get('input')||'')}};};
 form.oninput=event=>{if(event.target.name!=="source")scheduleDraft=readDraft();};
 const sourceSelect=form.querySelector('[name=source]');if(sourceSelect)sourceSelect.onchange=()=>{const previous=scheduleDraft.config.source,automaticName=scheduleDraft.name===scheduleSources[previous]||scheduleDraft.name===scheduleKinds.metadata.name;scheduleDraft=readDraft();if(automaticName){scheduleDraft.name=scheduleSources[scheduleDraft.config.source];form.querySelector('[name=name]').value=scheduleDraft.name;}};
 form.querySelector('[name=cadence]').onchange=()=>{scheduleDraft=readDraft();form.querySelector('[data-schedule-weekday]').hidden=scheduleDraft.config.cadence!=='weekly';form.querySelector('[data-schedule-time]').hidden=scheduleDraft.config.cadence==='hourly';};
 form.querySelector('[data-schedule-cancel]').onclick=()=>{if(scheduleBusy)return;scheduleDraft=null;showScheduleForm();};
 form.onsubmit=async event=>{
  event.preventDefault();if(scheduleBusy)return;
  scheduleDraft=readDraft();scheduleBusy=true;form.querySelector('[type=submit]').disabled=true;
  try{await cloud.saveSchedule(scheduleDraft);scheduleDraft=null;showScheduleForm();scheduleNotice('定时任务已保存。');await refreshScheduledTasks();}catch(error){scheduleNotice(error.message);}finally{scheduleBusy=false;if(scheduleDraft)showScheduleForm();}
 };
}
