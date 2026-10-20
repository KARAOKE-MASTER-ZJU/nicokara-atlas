let vocalJobs=[],vocalSubmitting=false,vocalPolling=false;
function vocalProgressPanel(){return '<section class="entry-task-section vocal-task-section" data-vocal-job-host aria-label="Vocal标注进度" hidden></section>';}
function vocalTime(seconds){if(!Number.isFinite(seconds))return '计算中';if(seconds<=0)return '已完成';if(seconds<60)return Math.ceil(seconds)+' 秒';if(seconds<3600)return Math.ceil(seconds/60)+' 分钟';return Math.floor(seconds/3600)+' 小时 '+Math.ceil(seconds%3600/60)+' 分钟';}
function displayVocalProgress(){
 const host=document.querySelector('[data-vocal-job-host]');if(!host)return;
 const active=vocalJobs.filter(job=>['queued','running','paused'].includes(job.status));
 const shown=active.length?active:vocalJobs.filter(job=>!dismissedTaskIds('vocal').includes(job.id)).slice(0,1);
 host.hidden=!shown.length;
 if(!shown.length){host.innerHTML='';host.taskStructure=null;return;}
 const markup=shown.map(job=>{
  const done=['completed','cancelled'].includes(job.status),fraction=job.current_phase==='inference'&&job.current_duration?Math.min(.95,job.current_seconds/job.current_duration):0;
  const status=job.status==='completed'?'标注完成':job.status==='cancelled'?'已中断':job.current_phase==='memory-wait'?'等待服务器空闲':job.status==='paused'?'已暂停':job.status==='queued'?'等待开始':'正在标注Vocal';
  const phase=job.current_phase==='download'?'正在下载音频':job.current_phase==='inference'?'正在检测人声':'';
  return `${done?`<button type="button" class="task-close" data-close-vocal-job="${esc(job.id)}" aria-label="关闭已完成任务" title="关闭已完成任务">×</button>`:''}<article class="resource-progress-card vocal-progress-card ${done?'resource-progress-completed':''}"><div class="vocal-progress-heading"><strong>${status}</strong><span>${done?'任务已结束':'预计剩余约 '+vocalTime(job.estimated_seconds)+(job.estimate_provisional?' · 初步估算':'')}</span></div><div class="job-metrics"><span><b>${job.completed} / ${job.total}</b><small>已处理资源</small></span><span><b>${job.labeled}</b><small>自动标注</small></span><span><b>${job.review_count}</b><small>Vocal待确认</small></span><span><b>${job.failed}</b><small>处理失败</small></span></div><progress max="${Math.max(1,job.total)}" value="${job.completed+fraction}" aria-label="Vocal标注进度"></progress><p class="job-current" role="status">${esc(job.current_title?(phase+'：'+job.current_title):done?'结果已保存到曲库；刷新曲库后查看标签。':'关闭网页后任务仍会在后台继续。')}${job.skipped?' · 已跳过 '+job.skipped+' 个已修改或不符合条件的资源':''}</p>${!done?`<div class="resource-job-actions"><button type="button" data-pause-vocal-job="${esc(job.id)}">${job.status==='paused'?'继续任务':'暂停任务'}</button><button type="button" data-cancel-vocal-job="${esc(job.id)}">中断任务</button></div>`:''}</article>`;
 }).join('');
 updateTaskProgress(host,JSON.stringify(shown.map(job=>[job.id,job.status])),markup);
 host.querySelectorAll('[data-close-vocal-job]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const id=button.dataset.closeVocalJob;await dismissFinishedTask('vocal',id);vocalJobs=vocalJobs.filter(job=>job.id!==id);displayVocalProgress();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
 host.querySelectorAll('[data-pause-vocal-job]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{const job=vocalJobs.find(item=>item.id===button.getAttribute('data-pause-vocal-job'));await cloud.pauseVocalJob(job.id,job.status!=='paused',adminSession?.access_token);await pollVocalJobs();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
 host.querySelectorAll('[data-cancel-vocal-job]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await cloud.cancelVocalJob(button.dataset.cancelVocalJob,adminSession?.access_token);await pollVocalJobs();}catch(error){showEditNotice(error.message);}finally{button.disabled=false;}});
}
async function pollVocalJobs(){
 if(!cloud.getVocalJobs||!currentUser||vocalPolling)return;vocalPolling=true;
 try{await syncDismissedTasks('vocal');const state=await cloud.getVocalJobs();vocalJobs=state.jobs||[];displayVocalProgress();}catch{/* Retry on the next poll without changing the local editing draft. */}finally{vocalPolling=false;if(typeof taskPollers!=='undefined')taskPollers[2]?.reschedule();}
}
async function startSelectedVocalJob(selectedIds=[...batchSelectedVideoIds],relabel=false){
 if(vocalSubmitting||!selectedIds.length)return;
 if(hasUnsavedEditChanges()){showEditNotice('请先保存编辑内容，再启动后台Vocal标注。');return;}
 if(!cloud.startVocalJob){showEditNotice('服务器尚未支持Vocal标注');return;}
 vocalSubmitting=true;document.querySelector('[data-task-vocal]')?.setAttribute('disabled','');
 try{
  const job=await cloud.startVocalJob(selectedIds,adminSession?.access_token,relabel);
  editMode=false;editSnapshot=null;batchMode=false;batchSelectedTrackIds.clear();batchSelectedVideoIds.clear();
  page='resource-search';vocalJobs=[job,...vocalJobs.filter(item=>item.id!==job.id)];render();
  showEditNotice('已提交 '+job.total+' 个资源。明确结果自动标注 On/Off，不确定结果标为 Vocal待确认。');
  void pollVocalJobs();
 }catch(error){showEditNotice(error.message);}finally{vocalSubmitting=false;document.querySelector('[data-task-vocal]')?.removeAttribute('disabled');if(typeof refreshResourceSelection==='function')refreshResourceSelection();}
}
