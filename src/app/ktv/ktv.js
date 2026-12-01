const AtlasKtv = (() => {
    const roomKey = 'nicokara-ktv-room', pendingKey = 'nicokara-ktv-pending';
    const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
    const saved = read(roomKey);
    try { localStorage.removeItem('nicokara-ktv-history'); localStorage.removeItem('nicokara-ktv-owner'); localStorage.removeItem('nicokara-ktv-allow-unverified'); } catch { /* Storage may be unavailable. */ }
    let room = saved && /^[a-zA-Z0-9_-]{1,20}$/.test(saved.roomId) && /^[0-9a-f-]{36}$/i.test(saved.uuid) ? saved : null;
    if (room) { room.connectionId ||= crypto.randomUUID(); save(roomKey, room); }
    let resourceCheckPrompt = null;
    let message = '';
    const storedPending = read(pendingKey);
    const pending = new Map(Array.isArray(storedPending) ? storedPending.filter(item => Array.isArray(item) && item.length === 2).slice(-1000) : []);
    const active = new Set();
    function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* In-memory connection still works. */ } }
    function savePending() { save(pendingKey, [...pending].slice(-1000)); }
    function parseRoom(value) {
        let id = value.trim();
        if (/^https?:\/\//i.test(id)) {
            let link;
            try { link = new URL(id); } catch { throw new Error('房间链接格式不正确'); }
            if (link.origin !== 'https://ktv.starfreedomx.top') throw new Error('请使用 ktv.starfreedomx.top 的房间链接');
            id = link.searchParams.get('roomId') || '';
        }
        if (!/^[a-zA-Z0-9_-]{1,20}$/.test(id)) throw new Error('请输入房间号或完整房间链接');
        return id;
    }
    function eligible(video) {
        try { const link = new URL(video?.url); return !resourceUnavailable(video) && link.protocol === 'https:' && ['www.bilibili.com','bilibili.com'].includes(link.hostname) && /^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.test(link.pathname); } catch { return false; }
    }
    function button(video, card = false, trackId = '') {
        if (editMode || resourceUnavailable(video)) return '';
        if (!room || !room.username?.trim()) {
            return card ? `<button type="button" class="song-action-icon song-copy-button" data-copy-resource="${esc(video.url)}" title="复制优先资源链接" aria-label="复制优先资源链接">${atlasIcon('copy')}</button>` : `<button type="button" class="video-copy" data-copy-video="${esc(video.url)}" data-copy-title="${esc(video.title)}" title="复制完整分享文本" aria-label="复制视频完整分享文本">${atlasIcon('copy')}</button>`;
        }
        if (batchMode || !eligible(video)) return '';
        return `<button type="button" class="${card ? 'song-action-icon' : 'video-copy'} ktv-song-button" data-ktv-video="${esc(video.id)}" ${trackId?`data-ktv-track="${esc(trackId)}"`:''} title="点歌" aria-label="点歌：${esc(video.title)}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>${card ? '' : '<span>点歌</span>'}</button>`;
    }
    function controls() {
        return `<button type="button" data-ktv-room aria-label="${room ? '已连接 KTV 房间 ' + esc(room.roomId) : '连接 KTV 房间'}" title="${room ? 'KTV 房间 ' + esc(room.roomId) : '连接 KTV 房间'}"><span class="ktv-dot${room ? ' online' : ''}" aria-hidden="true"></span><span>KTV${room ? ' ' + esc(room.roomId) : ''}</span></button>`;
    }
    function status() { return `<div class="ktv-status" role="status" aria-live="polite" ${message ? '' : 'hidden'}>${esc(message)}</div>`; }
    function update(text) {
        message = text;
        const status = root.querySelector('.ktv-status');
        if (status) { status.textContent = text; status.hidden = !text; }
    }
    function notify(text) {
        document.querySelector('.ktv-toast')?.remove();
        const notice = document.createElement('div');
        notice.className = 'ktv-toast'; notice.setAttribute('role','status');
        notice.textContent = text; document.body.appendChild(notice);
        setTimeout(()=>notice.remove(),1800);
    }
    function songTitle(video) {
        const version = versions.find(item=>item.id === video.songVersionId);
        const track = tracks.find(item=>item.id === version?.trackId);
        return (globalThis.AtlasKtvTitle.normalize(video.title) || track?.title || 'B站视频').trim().slice(0,100);
    }
    async function request(path, options = {}) {
        const base = String(window.NICOKARA_CLOUD_CONFIG?.apiBase || '').replace(/\/$/, '');
        try {
            const response = await fetch(base + '/api/ktv' + path, {...options, credentials:'include', signal:AbortSignal.timeout(60000), headers:{'Content-Type':'application/json'}});
            let data;
            try { data = await response.json(); } catch { throw Object.assign(new Error('点歌结果尚未确认，请点击重试'), {code:'KTV_UNCERTAIN'}); }
            if (!response.ok) throw Object.assign(new Error(data.message || '点歌请求失败'), {code:data.code,status:response.status});
            return data;
        } catch (error) {
            if (['TimeoutError','AbortError','TypeError'].includes(error.name)) throw Object.assign(new Error('网络中断，点歌结果尚未确认，请点击重试'), {code:'KTV_UNCERTAIN'});
            throw error;
        }
    }
    function connect(videoId) {
        const overlay = modal('连接 KTV 房间', `
              <label>房间号或链接<input name="ktvRoom" autocomplete="off" required value="${esc(room?.roomId || '')}"></label>
              <label>点歌显示用户名<input name="ktvUsername" autocomplete="nickname" required maxlength="20" value="${esc(currentUser || room?.username || '')}"></label>
              ${room ? `<a class="ktv-room-link" href="https://ktv.starfreedomx.top/room?roomId=${encodeURIComponent(room.roomId)}" target="_blank" rel="noopener noreferrer">打开当前房间 ↗</a>` : '<a class="ktv-room-link" href="https://ktv.starfreedomx.top/" target="_blank" rel="noopener noreferrer">前往 KTV 创建房间 ↗</a>'}
              <span class="auth-error" role="status"></span>
        `, {
            form: true,
            initialFocus: '[name="ktvRoom"]',
            lightDismiss: true,
            actions: `${room ? '<button type="button" class="dialog-danger-action dialog-leading" data-ktv-disconnect>断开连接</button>' : ''}<button type="submit">${videoId ? '连接并点歌' : '保存并连接'}</button>`
        });
        overlay.querySelector('.auth-dialog').classList.add('ktv-dialog');
        overlay.querySelector('.ktv-room-link')?.addEventListener('click', event => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            const destination = event.currentTarget.href;
            const roomWindow = window.open('about:blank', '_blank');
            if (roomWindow) {
                roomWindow.opener = null;
                roomWindow.location.replace(destination);
            } else {
                overlay.querySelector('.auth-error').textContent = '浏览器未允许打开新页面，请长按“打开当前房间”，选择在新标签页打开。';
            }
        });
        overlay.querySelector('[data-ktv-disconnect]')?.addEventListener('click', () => { room = null; save(roomKey,null); message = ''; overlay.remove(); render(); });
        overlay.querySelector('form').onsubmit = async event => {
            event.preventDefault();
            const form = event.currentTarget, submit = form.querySelector('[type="submit"]'), error = form.querySelector('.auth-error');
            submit.disabled = true; error.textContent = '正在检查房间…';
            try {
                const username = form.elements.ktvUsername.value.trim();
                if (!username || username.length > 20 || /[\u0000-\u001f\u007f]/.test(username)) throw new Error('请设置 1 到 20 个字符的点歌用户名');
                const connected = await request('/room?roomId=' + encodeURIComponent(parseRoom(form.elements.ktvRoom.value)));
                if (!overlay.isConnected) return;
                room = {roomId:connected.roomId, uuid:connected.uuid, username, connectionId:crypto.randomUUID()}; save(roomKey,room);
                message = '';
                overlay.remove(); render();
                if (typeof videoId === 'function') void videoId();
                else if (videoId) void add(videoId);
            } catch (err) { error.textContent = err.message; submit.disabled = false; }
        };
    }
    function pendingInput(video, connected) {
        const key = connected.uuid + ':' + video.id;
        let input = pending.get(key);
        if (!input) {
            input = {...connected, requestId:crypto.randomUUID(), song:{id:crypto.randomUUID(), title:songTitle(video), url:video.url, addedBy:connected.username}};
            pending.set(key,input);
        }
        delete input.allowUnverified;
        input.connectionId = connected.connectionId;
        input.skipResourceCheck = connected.skipResourceCheck === true;
        if (!input.song.addedBy) input.song.addedBy = connected.username;
        savePending();
        return input;
    }
    const resourceCheckFailed = error => ['KTV_RESOURCE_UNVERIFIED','KTV_RESOURCE_INVALID'].includes(error.code);
    async function confirmSkipResourceCheck(connected, error) {
        if (!room || room.connectionId !== connected.connectionId) return false;
        if (room.skipResourceCheck === true) return true;
        if (resourceCheckPrompt?.connectionId === connected.connectionId) return resourceCheckPrompt.promise;
        if (room.resourceCheckPrompted) return false;
        let finish;
        const promise = new Promise(resolve => { finish = resolve; });
        const prompt = {connectionId:connected.connectionId,promise};
        resourceCheckPrompt = prompt;
        const overlay = modal('跳过本次连接的资源检查？', `<p role="alert">${error.code === 'KTV_RESOURCE_INVALID' ? '本次检查提示资源已失效或不可播放。' : '暂时无法确认资源有效性。'}确认后将继续本次点歌，并在断开或重新连接前跳过所有点歌资源的有效性检查。资源可能无法播放。</p>`, {
            form: true,
            initialFocus: '[data-ktv-keep-check]',
            actions: '<button type="button" data-ktv-keep-check>取消，保留检查</button><button type="submit" data-ktv-skip-check>确认跳过并继续点歌</button>'
        });
        const remove = overlay.remove.bind(overlay);
        overlay.remove = () => {
            if(room?.connectionId===connected.connectionId){room.resourceCheckPrompted=true;save(roomKey,room);}
            finish(false); remove();
        };
        const cancel = overlay.querySelector('[data-ktv-keep-check]');
        cancel.onclick = () => overlay.remove();
        overlay.querySelector('form').onsubmit = event => {
            event.preventDefault();
            const accepted = room?.connectionId === connected.connectionId;
            if (accepted) { room.skipResourceCheck = true; save(roomKey,room); }
            finish(accepted); overlay.remove();
        };
        try { return await promise; }
        finally { if (resourceCheckPrompt === prompt) resourceCheckPrompt = null; }
    }
    let songQueue = Promise.resolve();
    const batchWaiters = [];
    const queuedSongs = new Map();
    function enqueueSong(operation) {
        const next = songQueue.then(async()=>{
            if(batchRunning)await new Promise(resolve=>batchWaiters.push(resolve));
            return operation();
        });
        songQueue = next.catch(() => {});
        return next;
    }
    function enqueueUniqueSong(key, operation) {
        if(queuedSongs.has(key))return queuedSongs.get(key);
        const next=enqueueSong(operation).finally(()=>queuedSongs.delete(key));
        queuedSongs.set(key,next);return next;
    }
    function add(videoId, quiet = false, allowFallback = false) { return enqueueUniqueSong('video:'+videoId,() => addNow(videoId,quiet,allowFallback)); }
    async function addNow(videoId, quiet = false, allowFallback = false) {
        const video = videos.find(item => item.id === videoId);
        if (!eligible(video)) { update('请选择有效的 B 站视频资源'); return; }
        if (!room || !room.username?.trim()) { connect(videoId); return; }
        const connected = {...room}, key = connected.uuid + ':' + videoId;
        if (active.has(key)) return;
        const input = pendingInput(video, connected);
        active.add(key);
        root.querySelectorAll('[data-ktv-video]').forEach(button => { if (button.dataset.ktvVideo === videoId) button.disabled = true; });
        update(`正在${input.skipResourceCheck ? '' : '检查资源并'}加入房间 ${connected.roomId}…`);
        try {
            let result;
            try { result = await request('/song', {method:'POST', body:JSON.stringify(input)}); }
            catch (error) {
                if (!resourceCheckFailed(error) || !await confirmSkipResourceCheck(connected,error)) throw error;
                input.skipResourceCheck = true; savePending();
                update(`正在加入房间 ${connected.roomId}…`);
                result = await request('/song', {method:'POST', body:JSON.stringify(input)});
            }
            if (!result.success) throw new Error('点歌未成功，请重试');
            pending.delete(key); savePending();
            update('');
            if (!quiet) notify(`已加入房间 ${connected.roomId}：${globalThis.AtlasKtvTitle.normalize(result.song?.title || input.song.title) || songTitle(video)}`);
            return true;
        } catch (error) {
            update(error.message);
            if (error.code === 'KTV_ROOM_CHANGED' && room?.uuid === connected.uuid) { room = null; save(roomKey,null); render(); }
            return allowFallback&&error.code==='KTV_RESOURCE_INVALID'?'invalid':false;
        } finally {
            active.delete(key);
            root.querySelectorAll('[data-ktv-video]').forEach(button => { if (button.dataset.ktvVideo === videoId) button.disabled = false; });
        }
    }
    const activeSongs=new Set();
    function addSong(trackId) { return enqueueUniqueSong('track:'+trackId,() => addSongNow(trackId)); }
    async function addSongNow(trackId) {
        if(activeSongs.has(trackId))return;
        if(!room||!room.username?.trim()){connect(()=>addSong(trackId));return;}
        activeSongs.add(trackId);
        let changed=false;
        try {
            for(;;){
                const video=selectPreferredResource(songResources(trackId).filter(eligible),trackId);
                if(!video){update('没有其他可用资源，请检查资源状态');return false;}
                const result=await addNow(video.id,false,true);
                if(result!=='invalid')return result;
                rejectedSongResources.add(video.id);changed=true;
            }
        }finally{activeSongs.delete(trackId);if(changed)render();}
    }
    const batchKey = 'nicokara-ktv-batch';
    let batch = read(batchKey);
    if (!batch || typeof batch.id !== 'string' || !Array.isArray(batch.items) || !Array.isArray(batch.choices)) batch = null;
    if (batch) batch.items.forEach((input,index)=>{
        const videoId = batch.choices[index]?.videoId;
        if (!videoId || !input?.song?.id || !input.uuid) return;
        const key = input.uuid + ':' + videoId;
        if (!pending.has(key)) pending.set(key,input);
    });
    let batchRunning = !!batch, batchPolling = false;
    async function pollBatch() {
        if (!batch || batchPolling) return;
        batchPolling = true;
        try {
            const job = batch.accepted
                ? await request('/batches?id=' + encodeURIComponent(batch.id))
                : await request('/batches', {method:'POST',body:JSON.stringify({id:batch.id,items:batch.items})});
            batch.accepted = true; save(batchKey,batch);
            if(job.status==='awaiting_confirmation') {
                update('批量点歌已暂停，正在等待资源检查确认…');
                const accepted=await confirmSkipResourceCheck(batch.items[job.resourceError.index],job.resourceError);
                await request('/batches',{method:'POST',body:JSON.stringify({id:batch.id,action:'resume',skipResourceCheck:accepted})});
                if(accepted)batch.items.forEach(input=>{input.skipResourceCheck=true;});
                save(batchKey,batch);
                return;
            }
            for (const result of job.results || []) if (result.success) {
                const choice = batch.choices[result.index], input = batch.items[result.index];
                if (!choice || !input) continue;
                choice.trackIds.forEach(id=>batchSelectedTrackIds.delete(id));
                choice.videoIds.forEach(id=>batchSelectedVideoIds.delete(id));
                const key = input.uuid + ':' + choice.videoId;
                if (pending.get(key)?.song.id === input.song.id) pending.delete(key);
            }
            savePending();
            if (job.status === 'completed') {
                batch = null; save(batchKey,null); batchRunning = false;
                message = `批量点歌完成 · 成功 ${job.succeeded} · 失败 ${job.failed}${job.failed ? '，失败项可重试' : ''}`;
                render();
            } else {
                update(`服务器批量点歌 ${job.completed}/${job.total} · 成功 ${job.succeeded} · 失败 ${job.failed} · 关闭网页后仍会继续`);
            }
        } catch (error) {
            if ([400,403,409].includes(error.status)) {
                batch = null; save(batchKey,null); batchRunning = false;
                message = error.message; render();
            } else update(batch.accepted ? '暂时无法获取进度，服务器仍在处理；稍后自动重查' : '提交结果尚未确认，正在重试确认，请暂时保留网页');
        } finally {
            batchPolling = false;
            if(!batchRunning)batchWaiters.splice(0).forEach(resolve=>resolve());
            if (batch) setTimeout(()=>void pollBatch(),2500);
        }
    }
    function batchChoices(results, allTracks = false) {
        const chosen = new Map();
        const include = (video, trackId) => {
            if (!eligible(video)) return;
            const link = new URL(video.url), key = link.pathname.replace(/\/$/,'') + ':p' + (link.searchParams.get('p') || '1');
            let item = chosen.get(key);
            if (!item) { item = {video,trackIds:[],videoIds:[]}; chosen.set(key,item); }
            if (trackId) item.trackIds.push(trackId); else item.videoIds.push(video.id);
        };
        const selections = [];
        for (const result of results) {
            const resources = result.versions.flatMap(item => item.videos).filter(eligible).sort((a,b) => resourcePriority(b)-resourcePriority(a));
            if (allTracks || batchSelectedTrackIds.has(result.track.id)) selections.push({kind:'track',id:result.track.id,video:selectPreferredResource(resources,result.track.id)});
            for (const video of resources) if (!allTracks && batchSelectedVideoIds.has(video.id)) selections.push({kind:'video',id:video.id,video});
        }
        const order = item => typeof batchSelectionOrder === 'undefined' ? 0 : batchSelectionOrder.get(item.kind + ':' + item.id) || 0;
        if (!allTracks) selections.sort((a,b)=>order(a)-order(b));
        selections.forEach(item=>include(item.video,item.kind==='track'?item.id:undefined));
        return [...chosen.values()];
    }
    function batchAdd(results, allTracks = false) { return enqueueSong(() => batchAddNow(results, allTracks)); }
    async function batchAddNow(results, allTracks) {
        if (batchRunning) return;
        const choices = batchChoices(results, allTracks);
        if (!choices.length) { update('所选内容没有可点歌的 B 站资源'); return; }
        if (choices.length > 1000) { update('每次最多点 1,000 首歌曲，请分批选择'); return; }
        if (!room || !room.username?.trim()) { connect(() => batchAdd(results, allTracks)); return; }
        batchRunning = true;
        root.querySelectorAll('[data-ktv-batch], [data-queue-collection]').forEach(button => button.disabled = true);
        batch = {id:crypto.randomUUID(),accepted:false,items:choices.map(choice=>pendingInput(choice.video,{...room})),choices:choices.map(choice=>({videoId:choice.video.id,trackIds:allTracks ? [] : choice.trackIds,videoIds:choice.videoIds}))};
        save(batchKey,batch);
        update(`正在提交 ${choices.length} 首歌曲到服务器…`);
        await pollBatch();
    }
    function bind() {
        if (batch) { update('正在恢复服务器批量点歌进度…'); void pollBatch(); }
        root.addEventListener('click', event => {
            const button = event.target.closest('[data-ktv-video], [data-ktv-room]');
            if (!button || !root.contains(button)) return;
            event.preventDefault(); event.stopPropagation();
            if (button.hasAttribute('data-ktv-room')) connect(); else if(button.dataset.ktvTrack)void addSong(button.dataset.ktvTrack);else void add(button.dataset.ktvVideo);
        });
    }
    return {button, controls, status, bind, parseRoom, batchAdd, batchChoices, isBatchRunning:()=>batchRunning};
})();
