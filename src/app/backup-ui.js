function downloadJsonBackup() {
    if(!requireUserLogin())return;
    const backup = window.NicokaraBackup.create(libraryPayload(), favorites, {pageSize}, currentUser || null);
    const blob = new Blob([JSON.stringify(backup, null, 2)], {type: 'application/json;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nicokara-atlas-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function setupBackupButton() {
    const button=root.querySelector('[data-backup]');
    if(!button)return;
    button.onclick=()=>requestEditExit(showBackupDialog);

}

function showBackupDialog() {
    if(!requireUserLogin())return;
    const overlay = modal(`<button class="auth-close" data-auth-close aria-label="关闭">×</button>
      <header class="backup-heading"><h2>备份与恢复</h2><p>下载完整副本，或选择备份文件恢复。</p></header>
      <div class="backup-stats"><div><strong>${tracks.length.toLocaleString('zh-CN')}</strong><span>歌曲</span></div><div><strong>${videos.length.toLocaleString('zh-CN')}</strong><span>资源</span></div><div><strong>${favorites.length.toLocaleString('zh-CN')}</strong><span>收藏</span></div></div>
      <section class="backup-section"><div class="backup-section-title"><div><h3>下载备份</h3><p>曲库、资源、标签与本机设置</p></div></div><button type="button" class="backup-primary" data-backup-export>下载备份 <span aria-hidden="true">↓</span></button></section>
      <section class="backup-section"><div class="backup-section-title"><div><h3>从文件恢复</h3><p>JSON 文件 · 最大 50 MB</p></div></div><label class="backup-file-picker"><span>选择备份文件</span><small>JSON · 最大 50 MB</small><input type="file" accept=".json,application/json" data-backup-file aria-label="选择完整 JSON 备份"></label><p class="backup-preview" data-backup-preview role="status">恢复前会自动备份当前曲库。</p><button type="button" class="backup-restore" data-backup-restore disabled>确认恢复</button></section>
      <footer class="backup-footer"><div><strong>本机版本历史</strong><small>此设备保存的副本</small></div><button type="button" data-backup-history>查看历史 <span aria-hidden="true">→</span></button></footer>`);
    overlay.querySelector('.auth-dialog').classList.add('backup-dialog', 'backup-compact');

    const preview = overlay.querySelector('[data-backup-preview]');
    const restore = overlay.querySelector('[data-backup-restore]');
    let candidate = null;
    overlay.querySelector('[data-backup-export]').onclick = () => {
        try { downloadJsonBackup(); preview.textContent = '完整备份已下载。'; }
        catch (error) { preview.textContent = `导出失败：${error.message}`; }
    };
    overlay.querySelector('[data-backup-history]').onclick = () => { overlay.remove(); void showVersionHistory(); };
    let selection = 0;
    overlay.querySelector('[data-backup-file]').onchange = async event => {
        const currentSelection = ++selection;
        candidate = null;
        restore.disabled = true;
        const file = event.target.files?.[0];
        preview.dataset.state = '';
        preview.textContent = file ? '正在读取备份…' : '恢复前会自动备份当前曲库。';
        overlay.querySelector('.backup-file-picker > span').textContent = file ? file.name : '选择备份文件';
        if (!file) return;
        try {
            if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB');
            const parsed = window.NicokaraBackup.parse(JSON.parse(await file.text()));
            if (currentSelection !== selection) return;
            candidate = parsed;
            const canRestoreFavorites = !currentUser || candidate.favoritesOwner === currentUser;
            preview.textContent = `${candidate.library.tracks.length} 首歌曲、${candidate.library.versions.length} 个演唱版本、${candidate.library.videos.length} 个视频、${candidate.library.tags.length} 个标签、${candidate.favorites.length} 项收藏。恢复将替换当前曲库，并尝试同步云端。${canRestoreFavorites ? '收藏恢复到本机，不自动写入云端收藏。' : '收藏属于其他用户，将保留当前收藏。'}`;
            preview.dataset.state = 'ready';
            restore.disabled = false;
        } catch (error) {
            if (currentSelection === selection) { preview.dataset.state = 'error'; preview.textContent = `无法恢复：${error.message}`; }
        }
    };
    restore.onclick = async () => {
        if (!candidate || editMode || researching) return;
        const restoring = candidate;
        restore.disabled = true;
        overlay.querySelector('[data-backup-file]').disabled = true;
        try {
            await saveVersionBackup('JSON 恢复前自动备份');
            applyLibraryData(restoring.library);
            if (!currentUser || restoring.favoritesOwner === currentUser) favorites = [...restoring.favorites];
            else {
                const validIds = new Set([...tracks, ...versions].map(item => item.id));
                favorites = favorites.filter(id => validIds.has(id));
            }
            pageSize = restoring.preferences.pageSize;
            localStorage.setItem('nicokara-page-size', String(pageSize));
            localStorage.setItem('nicokara-favorites', JSON.stringify(favorites));
            selected = []; query = ''; songPage = 1; expandedVideos = [];
            persistLibrary();
            overlay.remove();
            render();
            showEditNotice('已恢复到本机；云端同步状态见页面上方');
        } catch (error) {
            preview.textContent = `恢复失败：${error.message}`;
            restore.disabled = false;
            overlay.querySelector('[data-backup-file]').disabled = false;
        }
    };
}
