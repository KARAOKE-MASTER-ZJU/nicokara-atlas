// Browser application: bootstrap. See src/app/README.md.
void initializeCloud().then(backfillCollectionResourceWeights).catch(error => console.warn('合集权重补算暂未完成', error.message));
window.addEventListener('beforeunload', guardEditUnload);
window.addEventListener('pagehide', () => { if (favoriteStorageTimer !== null) saveFavoriteCache(); });

void pollResourceSearch();
setInterval(pollResourceSearch, 3000);
void pollResourceChecks();
setInterval(pollResourceChecks,3000);
void pollVocalJobs();
setInterval(pollVocalJobs,3000);
setInterval(refreshScheduledTasks,15000);

bindBilibiliAppLinks();
AtlasKtv.bind();
