// Browser application: accounts. See src/app/README.md.
function requireUserLogin(){if(currentUser)return true;showUserLogin();return false;}
const favoriteWrites = new Map();
let favoriteWriteRevision = 0;
let favoriteStorageTimer = null, favoriteRenderTimer = null, batchFavoriteBusy = false;
function saveFavoriteCache() {
    clearTimeout(favoriteStorageTimer);
    favoriteStorageTimer = null;
    localStorage.setItem('nicokara-favorites', JSON.stringify(favorites));
}
function scheduleFavoriteCache() {
    clearTimeout(favoriteStorageTimer);
    favoriteStorageTimer = setTimeout(saveFavoriteCache, 0);
}
function updateFavoriteButton(id, button) {
    if (!button?.isConnected) button = [...root.querySelectorAll('[data-fav]')].find(item => item.dataset.fav === id);
    if (!button) return;
    const enabled = favorites.includes(id);
    button.classList.toggle('liked', enabled);
    button.title = enabled ? '取消收藏' : '收藏';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(enabled));
}
function refreshFavoriteView(id, button) {
    updateFavoriteButton(id, button);
    if (page !== 'favorites') return;
    // Let the clicked heart paint before rebuilding a changed favorites list.
    if (favoriteRenderTimer !== null) return;
    requestAnimationFrame(() => {
        favoriteRenderTimer = setTimeout(() => {
            favoriteRenderTimer = null;
            if (page === 'favorites') render();
        }, 0);
    });
    favoriteRenderTimer = -1;
}
async function toggleFav(id, button) {
    if (!requireUserLogin()) return;
    if (batchFavoriteBusy) { showEditNotice('正在同步批量收藏，请稍候'); return; }
    if (page === 'favorites' && cloud.getFavoriteCollections) { await showFavoriteCollectionPicker(id); return; }
    favoriteWriteRevision++;
    const username = currentUser, before = favorites.includes(id), enabled = !before;
    favorites = enabled ? [...favorites, id] : favorites.filter(value => value !== id);
    refreshFavoriteView(id, button);
    scheduleFavoriteCache();
    if (!cloud.configured) return;
    const key = JSON.stringify([username,id]);
    let entry = favoriteWrites.get(key);
    if (!entry) { entry = {confirmed:before,revision:0,promise:Promise.resolve()}; favoriteWrites.set(key,entry); }
    const revision = ++entry.revision;
    entry.promise = entry.promise.then(async () => {
        if (currentUser !== username) return;
        try { await cloud.setFavorite(username,id,enabled); entry.confirmed = enabled; }
        catch (error) {
            if (currentUser !== username || entry.revision !== revision) return;
            favorites = entry.confirmed ? [...new Set([...favorites,id])] : favorites.filter(value=>value!==id);
            refreshFavoriteView(id, button);
            scheduleFavoriteCache();
            showEditNotice(`收藏同步失败：${error.message}`);
        }
    });
    const pending = entry.promise;
    await pending;
    if (entry.promise === pending) favoriteWrites.delete(key);
    if (cloud.getFavoriteCollections && !favoriteWrites.size && currentUser === username) {
        const revision = favoriteWriteRevision;
        try {
            const saved = await cloud.getFavoriteCollections();
            if (currentUser === username && favoriteWriteRevision === revision && !favoriteWrites.size) {
                acceptFavoriteCollections(saved,username);
                if (page === 'favorites') render();
            }
        } catch (error) { if (currentUser === username) showEditNotice('收藏夹同步失败：' + error.message); }
    }
}

function modal(html) {
    document.querySelector('.auth-overlay')?.remove();
    const previousFocus = document.activeElement;
    const previousControl = ['data-account','data-backup','data-admin-page','data-edit-mode'].find(attribute => previousFocus?.hasAttribute(attribute));
    const overlay = document.createElement('div');
    overlay.className = 'auth-overlay';
    overlay.innerHTML = `<div class="auth-dialog" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
    const dialog = overlay.querySelector('.auth-dialog');
    dialog.setAttribute('aria-label', dialog.querySelector('h2')?.textContent || '账户操作');
    overlay.querySelectorAll('[data-auth-close]').forEach(button => button.setAttribute('aria-label', '关闭弹窗'));
    const remove = overlay.remove.bind(overlay);
    overlay.remove = () => {
        remove();
        const target = previousFocus?.isConnected ? previousFocus : previousControl ? document.querySelector(`[${previousControl}]`) : null;
        target?.focus({preventScroll:true});
    };
    overlay.onclick = event => { if (event.target.closest('[data-auth-close]')) overlay.remove(); };
    overlay.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); overlay.remove(); return; }
        if (event.key !== 'Tab') return;
        const controls = [...dialog.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(element => !element.disabled && element.checkVisibility());
        const first = controls[0], last = controls.at(-1);
        if (!first) { event.preventDefault(); dialog.focus(); }
        else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { event.preventDefault(); first.focus(); }
    };
    document.body.appendChild(overlay);
    (overlay.querySelector('[data-auth-close]') || dialog).focus({preventScroll:true});
    return overlay;
}

async function finishUserLogin(profile, overlay) {
    currentUser = profile.username;
    if(typeof refreshTaskProgress==='function')void refreshTaskProgress();
    await loadResourcePreferences();
    favorites = await cloud.getFavorites(currentUser);
    await loadFavoriteCollections(currentUser);
    localStorage.setItem('nicokara-favorites', JSON.stringify(favorites));
    overlay.remove(); render(); showEditNotice('已登录：' + currentUser);
}
function showUserLogin(register = false) {
    const overlay = modal(`<button class="auth-close" data-auth-close>×</button><h2>${register ? '注册账号' : '用户登录'}</h2><p>${register ? '请设置自己的登录密码。已有账号仍使用原密码登录。' : '使用用户名和密码登录。登录状态保留 30 天，可随时退出登录。'}</p><form><label>用户名<input name="username" minlength="2" maxlength="24" required autocomplete="username"></label><label>密码<input name="password" type="password" required autocomplete="${register ? 'new-password' : 'current-password'}"></label>${register ? '<label>确认密码<input name="confirmPassword" type="password" required autocomplete="new-password"></label>' : ''}<span class="auth-error"></span><button type="submit">${register ? '注册' : '登录'}</button><button type="button" class="auth-secondary" data-auth-mode>${register ? '已有账号，去登录' : '没有账号，去注册'}</button></form>`);
    overlay.querySelector('[data-auth-mode]').onclick = () => showUserLogin(!register);
    overlay.querySelector('form').onsubmit = async event => {
        event.preventDefault(); const form=event.currentTarget, button=form.querySelector('[type="submit"]'), error=form.querySelector('.auth-error');
        button.disabled=true; error.textContent='正在处理…';
        try {const name=form.username.value.trim();if([...form.password.value].length>128)throw new Error('请输入128位以内的密码');if(register&&form.password.value!==form.confirmPassword.value)throw new Error('两次密码不一致');const profile=register ? await cloud.registerUsername(name,form.password.value) : await cloud.loginUsername(name,form.password.value); await finishUserLogin(profile,overlay);}
        catch(err){error.textContent=err.message;button.disabled=false;}
    };
}
function showChangePassword() {
    const overlay=modal('<button class="auth-close" data-auth-close>×</button><h2>修改密码</h2><form><label>当前密码<input name="oldPassword" type="password" required autocomplete="current-password" maxlength="128"></label><label>新密码<input name="newPassword" type="password" required autocomplete="new-password"></label><label>确认新密码<input name="confirmPassword" type="password" required autocomplete="new-password"></label><span class="auth-error"></span><button type="submit">保存新密码</button></form>');
    overlay.querySelector('form').onsubmit=async event=>{
        event.preventDefault();const form=event.currentTarget,button=form.querySelector('button'),error=form.querySelector('.auth-error');
        if([...form.newPassword.value].length>128){error.textContent='请输入128位以内的密码';return;}
        if(form.newPassword.value!==form.confirmPassword.value){error.textContent='两次新密码不一致';return;}
        button.disabled=true;try{await cloud.changePassword(form.oldPassword.value,form.newPassword.value);overlay.remove();showEditNotice('密码已修改，其他登录已失效');}catch(err){error.textContent=err.message;button.disabled=false;}
    };
}

function showAdminLogin() { if (!cloud.configured) {
    page = 'admin';
    render();
    return;
} const overlay = modal(`<button class="auth-close" data-auth-close>×</button><h2>管理员登录</h2><p>使用管理员邮箱和密码发布共享曲库。</p><form id="adminLogin"><label>邮箱<input name="email" type="email" required autocomplete="username"></label><label>密码<input name="password" type="password" required autocomplete="current-password"></label><span class="auth-error"></span><button type="submit">登录</button></form>`); overlay.querySelector('form').onsubmit = async (event) => { event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'), error = form.querySelector('.auth-error'); button.disabled = true; error.textContent = '正在验证…'; try {
    const session = await cloud.loginAdmin(form.email.value.trim(), form.password.value);
    if (!(await cloud.isAdmin(session.access_token)))
        throw new Error('该账号没有管理员权限');
    adminSession = session;
    overlay.remove();
    page = 'admin';
    render();
    showEditNotice('管理员登录成功');
}
catch (err) {
    error.textContent = err.message;
    button.disabled = false;
} }; }

function showAccount() {
    if(!cloud.configured){showEditNotice('当前为本地模式，请先配置云端服务');return;}
    if(!currentUser){showUserLogin();return;}
    const skin=window.NicokaraSkin.get();
    const overlay=modal(`<button class="auth-close" data-auth-close>×</button><h2>${esc(currentUser)}</h2><p>${favorites.length} 项收藏已同步。</p><fieldset class="skin-picker"><legend>皮肤</legend><button type="button" data-skin-choice="pink" aria-pressed="${skin==='pink'}"><span class="skin-swatch skin-swatch-pink" aria-hidden="true"></span>粉色</button><button type="button" data-skin-choice="blue" aria-pressed="${skin==='blue'}"><span class="skin-swatch skin-swatch-blue" aria-hidden="true"></span>蓝色</button></fieldset><button type="button" class="auth-secondary" data-password>修改密码</button><button type="button" class="auth-secondary" data-logout>退出登录</button>`);
    overlay.querySelectorAll('[data-skin-choice]').forEach(button=>button.onclick=()=>{
        const selected=window.NicokaraSkin.set(button.dataset.skinChoice);
        overlay.querySelectorAll('[data-skin-choice]').forEach(option=>option.setAttribute('aria-pressed',String(option.dataset.skinChoice===selected)));
    });
    overlay.querySelector('[data-password]').onclick=()=>{overlay.remove();showChangePassword();};
    overlay.querySelector('[data-logout]').onclick=async()=>{
        try{await cloud.logout();}catch(error){showEditNotice(error.message);}
        currentUser='';favorites=[];clearCachedUsername();localStorage.removeItem('nicokara-favorites');overlay.remove();page='library';render();
    };
}

async function initializeCloud() {
    try {
      libraryStorage = window.NicokaraLibraryStorage.create();
      await libraryStorage.initialize();
      const cached = libraryStorage.getItem('nicokara-library');
      if (cached) applyLibraryData(window.NicokaraBackup.validateLibrary(JSON.parse(cached)));
    } catch (error) {
      render();
      showEditNotice(error.message);
      return;
    }
    librarySync = window.NicokaraLibrarySync.create({
      cloud, storage: libraryStorage,
      getLocal: () => JSON.parse(libraryStorage.getItem('nicokara-library') || JSON.stringify(libraryPayload())),
      async applyRemote(data) {
        const validated = window.NicokaraBackup.validateLibrary(data);
        let draft;
        if (editMode) {
          const result = window.NicokaraLibraryChanges.apply(validated, window.NicokaraLibraryChanges.diff(JSON.parse(editSnapshot), libraryPayload()));
          if (result.conflicts.length) throw Object.assign(new Error('编辑中的字段已有云端修改，请先保存或取消编辑'), {code: 'LIBRARY_CONFLICT', conflicts: result.conflicts});
          window.NicokaraBackup.validateLibrary(result.data);
        }
        libraryStorage.setItem('nicokara-library', JSON.stringify(validated));
        await libraryStorage.flush();
        const latest = window.NicokaraBackup.validateLibrary(JSON.parse(libraryStorage.getItem('nicokara-library')));
        if (editMode) {
          const result = window.NicokaraLibraryChanges.apply(latest, window.NicokaraLibraryChanges.diff(JSON.parse(editSnapshot), libraryPayload()));
          if (result.conflicts.length) throw Object.assign(new Error('编辑中的字段已有云端修改，请先保存或取消编辑'), {code: 'LIBRARY_CONFLICT', conflicts: result.conflicts});
          draft = window.NicokaraBackup.validateLibrary(result.data);
          editSnapshot = JSON.stringify({...latest, favorites});
        } else draft = null;
        applyLibraryData(draft || latest);
        markLibraryViewUpdated();
      },
      getToken: () => adminSession?.access_token,
      onState() { updateSyncStatus(); }
    });
    render();
    const refreshStartupView=()=>{
      if (!editMode && !hasPendingEntryInput() && !window.scrollY && !document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]')) render();
      else markLibraryViewUpdated();
    };
    const initialUser=currentUser;
    const sessionReady=(async()=>{
      if(cloud.configured&&cloud.restoreUserSession){
        try { const session=await cloud.restoreUserSession();if(currentUser!==initialUser)return;currentUser=session.username; }
        catch(error){
          if(currentUser!==initialUser)return;
          if(error.status!==401){showEditNotice('登录状态恢复失败：'+error.message);return;}
          currentUser='';favorites=[];localStorage.removeItem('nicokara-favorites');
        }
      }
      refreshStartupView();
      if(cloud.configured&&currentUser){
        if(typeof refreshTaskProgress==='function')void refreshTaskProgress();
        const owner=currentUser;
        await loadResourcePreferences();
        try{const saved=await cloud.getFavorites(owner);if(currentUser!==owner)return;favorites=saved;localStorage.setItem('nicokara-favorites',JSON.stringify(favorites));await loadFavoriteCollections(owner);}
        catch(error){showEditNotice('收藏连接失败：'+error.message);}
        refreshStartupView();
      }
    })();
    const libraryReady=librarySync.initialize().then(refreshStartupView);
    await Promise.all([sessionReady,libraryReady]);
  }

async function changeBatchFavorites(enabled) {
    if (batchFavoriteBusy || !requireUserLogin()) return;
    if(cloud.getFavoriteCollections&&page==='favorites'){await showFavoriteCollectionPicker([...batchSelectedTrackIds,...batchSelectedVideoIds]);return;}
    const ids=[...new Set([...batchSelectedTrackIds,...batchSelectedVideoIds])].filter(id=>favorites.includes(id)!==enabled);
    if(!ids.length){showEditNotice(enabled?'所选内容已在收藏中':'所选内容没有收藏');return;}
    const owner=currentUser;let completed=0;
    batchFavoriteBusy=true;
    const showProgress=()=>{
        const button=document.querySelector('[data-batch-favorite]');
        if(button){button.disabled=true;button.textContent='正在同步 '+completed+' / '+ids.length;}
    };
    showProgress();
    try {
        await Promise.all([...favoriteWrites.values()].map(entry=>entry.promise));
        for(let offset=0;offset<ids.length;offset+=500){
            if(currentUser!==owner)return;
            const chunk=ids.slice(offset,offset+500);
            if(cloud.configured){
                if(cloud.setFavoritesBatch)await cloud.setFavoritesBatch(chunk,enabled);
                else for(const id of chunk)await cloud.setFavorite(owner,id,enabled);
            }
            if(currentUser!==owner)return;
            const selectedIds=new Set(chunk);
            favorites=enabled?[...new Set([...favorites,...chunk])]:favorites.filter(id=>!selectedIds.has(id));
            completed+=chunk.length;saveFavoriteCache();showProgress();
        }
        if(cloud.getFavoriteCollections&&currentUser===owner)await loadFavoriteCollections(owner);
        showEditNotice('已'+(enabled?'添加':'取消')+' '+completed+' 项收藏');
    } catch(error) {
        if(currentUser===owner)showEditNotice('已同步 '+completed+' 项，剩余 '+(ids.length-completed)+' 项可重试：'+error.message);
    } finally {
        batchFavoriteBusy=false;
        if(currentUser===owner)render();
    }
}
async function addBatchFavorites() { return changeBatchFavorites(true); }
async function removeBatchFavorites() { return changeBatchFavorites(false); }
