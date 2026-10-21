let resourceCheckJobs=[],resourceCheckSubmitting=false,resourceCheckPolling=false;
function resourceCheckProgressPanel(){return '<section class="entry-task-section" data-resource-check-host aria-label="资源检查进度"></section>';}
function resourceCheckResultMessage(job){
 const saved=Number(job.checked||0)+Number(job.unavailable||0);
 if(job.status==='cancelled')return saved?'检查已停止，已确认的结果已保存，其余资源未更新。':'检查已停止，资源未更新。';
 if(job.failed)return saved?`已保存 ${saved} 个资源的检查结果；${job.failed} 个检查失败的资源未更新，请稍后重试。`:'本次未能确认资源状态，资源状态、标题和 Vocal 标签均未更新，请稍后重试。';
 return saved?'已确认的检查结果已保存，刷新页面查看。':'所有资源均已跳过，资源未更新。';
}
function displayResourceChecks(){
 const host=document.querySelector('[data-resource-check-host]');if(!host)return;
 const active=resourceCheckJobs.filter(j=>['queued','running','paused'].includes(j.status)),shown=active.length?active:resourceCheckJobs.filter(job=>!dismissedTaskIds('check').includes(job.id)).slice(0,1);
 if(!shown.length){host.innerHTML='';host.taskStructure=null;return;}
 const markup=shown.map(job=>{
  const done=['completed','cancelled'].includes(job.status),completed=job.checked+job.unavailable+job.failed+job.skipped;
  return `${done?`<button type="button" class="task-close" data-close-resource-check="${esc(job.id)}" aria-label="关闭已完成任务" title="关闭已完成任务">×</button>`:''}<article class="resource-progress-card"><div class="vocal-progress-heading"><strong>${job.status==='completed'?(job.failed?(job.checked+job.unavailable?'资源检查部分完成':'资源检查未成功'):'资源检查完成'):job.status==='cancelled'?'资源检查已停止':job.status==='paused'?'资源检查已暂停':job.status==='queued'?'资源检查 · 排队中':'正在检查资源'}</strong><span>${completed} / ${job.total} 个资源${done?'':' · '+(job.status==='queued'?'预计执行约 ':'预计剩余约 ')+vocalTime(job.estimated_seconds)+(job.estimate_provisional?' · 预估':'')}</span></div><div class="job-metrics"><span><b>${job.checked}</b><small>可用</small></span><span><b>${job.unavailable}</b><small>不可用</small></span><span><b>${job.failed}</b><small>检查失败</small></span><span><b>${job.skipped}</b><small>已跳过</small></span></div><progress max="${Math.max(1,job.total)}" value="${completed}" aria-label="资源检查进度"></progress><p class="job-current" role="status">${esc(done?resourceCheckResultMessage(job):(job.current_title||'关闭网页后仍会继续。'))}${job.last_error?' · '+esc(job.last_error):''}</p>${!done?`<div class="resource-job-actions"><button type="button" data-pause-resource-check="${esc(job.id)}">${job.status==='paused'?'继续':'暂停'}</button><button type="button" data-cancel-resource-check="${esc(job.id)}">停止</button></div>`:''}</article>`;
 }).join('');
 updateTaskProgress(host,JSON.stringify(shown.map(job=>[job.id,job.status])),markup);
 host.querySelectorAll('[data-close-resource-check]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const id=button.dataset.closeResourceCheck;await dismissFinishedTask('check',id);resourceCheckJobs=resourceCheckJobs.filter(job=>job.id!==id);displayResourceChecks();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
 host.querySelectorAll('[data-pause-resource-check]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const job=resourceCheckJobs.find(item=>item.id===button.getAttribute('data-pause-resource-check'));const updated=await cloud.pauseResourceCheck(job.id,job.status!=='paused',adminSession?.access_token);resourceCheckJobs=resourceCheckJobs.map(item=>item.id===updated.id?updated:item);displayResourceChecks();void pollResourceChecks();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
 host.querySelectorAll('[data-cancel-resource-check]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const updated=await cloud.cancelResourceCheck(button.dataset.cancelResourceCheck,adminSession?.access_token);resourceCheckJobs=resourceCheckJobs.map(item=>item.id===updated.id?updated:item);displayResourceChecks();void pollResourceChecks();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
}
async function pollResourceChecks(){
 if(!currentUser||!cloud.getResourceChecks||resourceCheckPolling)return;resourceCheckPolling=true;
 try{await syncDismissedTasks('check');resourceCheckJobs=(await cloud.getResourceChecks()).jobs||[];displayResourceChecks();}catch{/* Retry without changing an editing draft. */}finally{resourceCheckPolling=false;if(typeof taskPollers!=='undefined')taskPollers[1]?.reschedule();}
}
async function startSelectedResourceCheck(selectedIds=[...batchSelectedVideoIds]){
 if(resourceCheckSubmitting||!selectedIds.length)return;
 if(hasUnsavedEditChanges()){showEditNotice('请先保存编辑内容，再启动后台资源检查。');return;}
 if(!cloud.startResourceCheck){showEditNotice('服务器尚未支持资源检查');return;}
 resourceCheckSubmitting=true;if(typeof refreshResourceSelection==='function')refreshResourceSelection({selectionChanged:false});
 try{
  const selected=videos.filter(video=>selectedIds.includes(video.id)&&resourceCheckEligible(video)).map(video=>video.id);
  if(!selected.length){showEditNotice('所选资源已失效，暂无可检查的资源。');return;}
  const job=await cloud.startResourceCheck(selected,adminSession?.access_token);
  editMode=false;editSnapshot=null;batchMode=false;batchSelectedTrackIds.clear();batchSelectedVideoIds.clear();
  resourceCheckJobs=[job,...resourceCheckJobs.filter(j=>j.id!==job.id)];if(page==='resource-search')displayResourceChecks();
  showEditNotice(`已提交 ${job.total} 个资源，检查结果会自动保存。`);
  void pollResourceChecks();
 }catch(error){showEditNotice(error.message);}finally{resourceCheckSubmitting=false;document.querySelector('[data-task-check]')?.removeAttribute('disabled');if(typeof refreshResourceSelection==='function')refreshResourceSelection({selectionChanged:false});}
}
