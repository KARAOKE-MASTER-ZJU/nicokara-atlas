// Browser application: bootstrap. See src/app/README.md.
window.addEventListener('beforeunload', guardEditUnload);
window.addEventListener('pagehide', () => { if (favoriteStorageTimer !== null) saveFavoriteCache(); });

const hasActiveTasks = jobs => jobs.some(job => ['queued', 'running', 'submitted'].includes(job?.status || job?.last_status));
const taskPollers = [
    createTaskPoller({poll: pollResourceSearch, active: () => hasActiveTasks([resourceSearchJob, ...(resourceSearchJob?.queued_jobs || [])]), enabled: () => Boolean(cloud.getResourceSearch)}),
    createTaskPoller({poll: pollResourceChecks, active: () => hasActiveTasks(resourceCheckJobs), enabled: () => Boolean(currentUser && cloud.getResourceChecks)}),
    createTaskPoller({poll: pollVocalJobs, active: () => hasActiveTasks(vocalJobs), enabled: () => Boolean(currentUser && cloud.getVocalJobs)}),
    createTaskPoller({poll: refreshScheduledTasks, active: () => hasActiveTasks(scheduledTasks), interval:15000, enabled: () => Boolean(currentUser && cloud.getSchedules)})
];
function refreshTaskProgress(){
    if(typeof taskPollers==='undefined')return Promise.resolve([]);
    return Promise.allSettled(taskPollers.map(poller=>poller.refresh()));
}
let taskProgressPage='';
function refreshTaskProgressOnPageChange(nextPage){
    const entered=nextPage==='resource-search'&&taskProgressPage!==nextPage;
    taskProgressPage=nextPage;
    if(entered)void refreshTaskProgress();
}

window.addEventListener('pageshow', event => { if (event.persisted) taskPollers.forEach(poller => { void poller.refresh(); }); });

bindBilibiliAppLinks();
AtlasKtv.bind();
void initializeCloud().then(backfillCollectionResourceWeights).catch(error => console.warn('合集权重补算暂未完成', error.message));
