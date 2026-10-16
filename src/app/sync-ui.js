// Remote data updates must not replace the DOM the user is interacting with.
function hasPendingEntryInput() {
    return ['aTitle','aPerformer','aProject','aGroup','collectionUrl','batchCsvFile'].some(id=>document.getElementById(id)?.value);
}
function clearLibraryViewUpdate() {
    document.getElementById('libraryViewUpdate')?.remove();
}
function markLibraryViewUpdated() { clearLibraryViewUpdate(); }

function updateSyncStatus() {
    const state = librarySync?.state || {status: cloud.configured ? 'connecting' : 'local', message: cloud.configured ? '正在连接共享曲库…' : '本地模式'};
    let bar = root.querySelector('.sync-status');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'sync-status';
        root.querySelector('.topbar')?.after(bar);
    }
    bar.dataset.state = state.status;
    bar.hidden = state.status === 'synced';
    bar.innerHTML = `<span role="status" aria-live="polite">${esc(state.message)}</span>${state.status === 'error' || state.status === 'pending' ? '<button type="button" data-sync-retry>重试同步</button>' : ''}${state.status === 'conflict' ? '<button type="button" data-sync-conflict>处理冲突</button>' : ''}`;
    bar.querySelector('[data-sync-retry]')?.addEventListener('click', () => { void librarySync.retry(); });
    bar.querySelector('[data-sync-conflict]')?.addEventListener('click', showSyncConflict);
}

async function showSyncConflict() {
    if (editMode || researching) { showEditNotice('请先保存或取消当前操作'); return; }
    const overlay = modal(`<button class="auth-close" data-auth-close aria-label="关闭">×</button>
      <header class="backup-heading"><span class="backup-eyebrow">曲库同步</span><h2>云端曲库已有更新</h2><p>本机修改已保留，请核对两边的数据后选择如何继续。</p></header>
      <div class="conflict-comparison"><section><span>本机曲库</span><strong>${tracks.length.toLocaleString('zh-CN')} <small>首歌曲</small></strong><p>${videos.length.toLocaleString('zh-CN')} 个资源 · 含未同步修改</p></section><section><span>云端曲库</span><strong data-conflict-tracks>读取中…</strong><p data-conflict-videos>正在获取最新数据</p></section></div>
      <p class="backup-preview" data-conflict-summary role="status" aria-live="polite">正在读取云端摘要…</p>
      <section class="conflict-fields" data-conflict-fields hidden></section>
      <section class="backup-section"><div class="backup-section-title"><span class="backup-step">01</span><div><h3>使用云端版本</h3><p>先自动保存本机副本，再替换此设备的曲库。原数据可从本机版本历史恢复。</p></div></div><button type="button" class="backup-primary" data-conflict-load disabled>备份本机并载入云端</button></section>
      <section class="backup-section"><div class="backup-section-title"><span class="backup-step">02</span><div><h3>暂时保留本机版本</h3><p>继续查看本机数据，未同步修改将保留，等待之后处理。</p></div></div><button type="button" class="auth-secondary" data-conflict-keep>暂不处理，保留本机</button></section>
      <footer class="backup-footer"><div><strong>另存一份完整副本</strong><small>下载 JSON 文件，便于保管或恢复</small></div><button type="button" data-conflict-backup>下载备份 ↓</button></footer>`);
    overlay.querySelector('.auth-dialog').classList.add('backup-dialog', 'conflict-dialog');
    const summary = overlay.querySelector('[data-conflict-summary]');
    const load = overlay.querySelector('[data-conflict-load]');
    overlay.querySelector('[data-conflict-backup]').onclick = () => {
        try { downloadJsonBackup(); summary.textContent = '已下载本机完整备份。'; }
        catch (error) { summary.dataset.state = 'error'; summary.textContent = `下载失败：${error.message}`; }
    };
    overlay.querySelector('[data-conflict-keep]').onclick = () => overlay.remove();
    try {
        const remote = await cloud.loadLibraryState();
        if (!remote) throw new Error('云端暂无曲库，请保留本机数据');
        remote.data = window.NicokaraBackup.validateLibrary(remote.data);
        overlay.querySelector('[data-conflict-tracks]').textContent = `${remote.data.tracks.length.toLocaleString('zh-CN')} 首歌曲`;
        overlay.querySelector('[data-conflict-videos]').textContent = `${remote.data.videos.length.toLocaleString('zh-CN')} 个资源 · 最新云端版本`;
        summary.textContent = '摘要已读取。歌曲和资源数量相同，也可能存在内容修改。';
        summary.dataset.state = 'ready';
        const issues = await librarySync.inspectConflicts(remote);
        const fields = overlay.querySelector('[data-conflict-fields]');
        if (issues.length) {
            const labels = {tracks:'歌曲', versions:'演唱版本', videos:'资源', tags:'标签', title:'标题', note:'备注', aliases:'别名', tagIds:'标签', displayName:'歌手', url:'链接', name:'名称'};
            const describe = value => Object.prototype.hasOwnProperty.call(value, 'value') ? (typeof value.value === 'string' ? value.value : JSON.stringify(value.value)) : '已移除';
            fields.hidden = false;
            fields.innerHTML = `<h3>逐项处理冲突 <small>${issues.length} 项</small></h3><p>互不影响的修改会自动合并。请选择每个冲突字段保留哪一边。</p>${issues.map((issue, index) => {
                const item = remote.data[issue.group].find(item => item.id === issue.id)||issue.local?.value;
                return `<div class="conflict-field"><strong>${esc(labels[issue.group] || issue.group)} · ${esc(item?.title || item?.name || item?.displayName || issue.id)} / ${esc(labels[issue.field] || issue.field || '整条记录')}</strong><div class="conflict-values"><span><small>本机</small>${esc(describe(issue.local))}</span><span><small>云端</small>${esc(describe(issue.remote))}</span></div><div class="conflict-choice-actions" role="group" aria-label="选择保留内容"><button type="button" data-conflict-pick="${index}" data-use="local" aria-pressed="false">保留本机内容</button><button type="button" data-conflict-pick="${index}" data-use="remote" aria-pressed="false">保留云端内容</button><input type="hidden" data-conflict-choice="${index}" value=""></div></div>`;
            }).join('')}<button type="button" class="backup-primary" data-conflict-merge disabled>合并并同步</button>`;
            const merge = fields.querySelector('[data-conflict-merge]');
            const selectors = [...fields.querySelectorAll('[data-conflict-choice]')];
            const picks=[...fields.querySelectorAll('[data-conflict-pick]')];
            picks.forEach(button=>button.onclick=()=>{const index=Number(button.dataset.conflictPick);selectors[index].value=button.dataset.use;picks.filter(p=>Number(p.dataset.conflictPick)===index).forEach(p=>p.setAttribute('aria-pressed',String(p===button)));merge.disabled=selectors.some(item=>!item.value);});
            merge.onclick = async () => {
                merge.disabled = true; load.disabled = true;
                selectors.forEach(select => { select.disabled = true; });picks.forEach(button=>button.disabled=true);
                try {
                    await saveVersionBackup('字段冲突合并前自动备份');
                    const choices = Object.fromEntries(issues.map((issue, index) => [JSON.stringify([issue.group, issue.id, issue.field]), {use: selectors[index].value, local: issue.local, remote: issue.remote}]));
                    const saved = await librarySync.resolveFields(choices);
                    overlay.remove(); render();
                    showEditNotice(saved ? '冲突已合并并同步' : '合并已保留在本机，请查看同步状态');
                } catch (error) {
                    summary.dataset.state = 'error'; summary.textContent = error.message;
                    selectors.forEach(select => { select.disabled = false; });picks.forEach(button=>button.disabled=false);
                    merge.disabled = false; load.disabled = false;
                }
            };
            summary.textContent = '仅下列字段需要确认；其余修改将自动合并。';
        } else if (issues.length || librarySync.state.conflicts?.length) {
            summary.textContent = '存在记录新增、删除或关联冲突。请先下载备份，再选择保留本机或载入云端。';
        }
        load.disabled = false;
        load.onclick = async () => {
            load.disabled = true;
            load.textContent = '正在备份并载入…';
            try {
                const latest = await cloud.loadLibraryState();
                if (!latest) throw new Error('云端暂无曲库，请保留本机数据');
                latest.data = window.NicokaraBackup.validateLibrary(latest.data);
                await saveVersionBackup('云端冲突处理前自动备份');
                await librarySync.useRemote(latest);
                overlay.remove(); render();
            } catch (error) { summary.dataset.state = 'error'; summary.textContent = error.message; load.disabled = false; load.textContent = '备份本机并载入云端'; }
        };
    } catch (error) { summary.dataset.state = 'error'; summary.textContent = `无法载入云端：${error.message}`; }
}
