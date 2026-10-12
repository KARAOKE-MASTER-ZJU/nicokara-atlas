// Serialize cloud writes and retain local data when the remote baseline changes.
(function () {
  function create({cloud, storage, getLocal, applyRemote, onState, getToken = () => '', delay = 350}) {
    const changesApi = window.NicokaraLibraryChanges;
    const supportsChanges = Boolean(cloud.saveLibraryChanges && changesApi);
    const dirtyKey = 'nicokara-library-dirty';
    const baselineKey = 'nicokara-library-baseline';
    let baseline;
    try { baseline = JSON.parse(storage.getItem(baselineKey) || 'null'); } catch { baseline = null; }
    let pending = storage.getItem(dirtyKey) === '1';
    // A clean library is its own baseline; store it only once on disk.
    if(!pending&&supportsChanges&&baseline?.version&&!baseline.data){
      try{const cached=storage.getItem('nicokara-library');if(cached)baseline.data=JSON.parse(cached);}catch{ /* Invalid cache will be refreshed from the server. */ }
    }
    let initialized = false, revision = 0, timer, inFlight = null, initializing = null, retries = 0;
    let state = {status: cloud.configured ? 'connecting' : 'local', message: cloud.configured ? '正在连接共享曲库…' : '本地模式 · 修改保存在本机'};
    const copy = value => JSON.parse(JSON.stringify(value));
    function announce(status, message, conflicts = []) { state = {status, message, conflicts}; onState(state); }
    function remember(remote) {
      baseline = {version: remote?.version ?? null, ...(supportsChanges && remote?.data ? {data: copy(remote.data)} : {})};
      storage.setItem(baselineKey, JSON.stringify(pending?baseline:{version:baseline.version}));
    }
    async function drain() {
      if (!cloud.configured || !initialized || !pending || state.status === 'conflict') return false;
      if (inFlight) { await inFlight; return pending && state.status !== 'error' ? drain() : !pending; }
      const submittedRevision = revision;
      const data = copy(getLocal());
      const operation = (async () => {
        announce('saving', '已保存到本机 · 正在同步云端…');
        try {
          if (storage.flush) await storage.flush();
          const remote = supportsChanges && baseline?.data
            ? await cloud.saveLibraryChanges(changesApi.diff(baseline.data, data), getToken(), baseline)
            : await cloud.saveLibrary(data, getToken(), baseline.version);
          if (supportsChanges) {
            // Rebase edits saved while this request was in flight onto the server's merged result.
            const latest = copy(getLocal());
            const rebased = changesApi.apply(remote.data, changesApi.diff(data, latest));
            if (rebased.conflicts.length) throw Object.assign(new Error('同步期间同一字段发生修改'), {code: 'LIBRARY_CONFLICT', conflicts: rebased.conflicts});
            await applyRemote(copy(rebased.data));
          }
          remember(remote);
          retries = 0;
          if (storage.flush) await storage.flush();
          if (submittedRevision === revision) {
            storage.removeItem(dirtyKey);
            pending = false;
            storage.setItem(baselineKey, JSON.stringify({version:baseline.version}));
            if (storage.flush) await storage.flush();
            announce('synced', '已同步到云端');
          } else announce('pending', '已保存到本机 · 等待同步最新修改');
          return true;
        } catch (error) {
          announce(error.code === 'LIBRARY_CONFLICT' ? 'conflict' : 'error', error.code === 'LIBRARY_CONFLICT'
            ? '同一字段或关联数据发生冲突 · 本机修改已保留，请处理冲突'
            : `已保存到本机 · 同步失败：${error.message}`, error.conflicts || []);
          if (error.retryable && retries < 3 && supportsChanges) {
            const wait = [2000, 5000, 10000][retries++];
            announce('error', `本机修改已保留 · ${Math.round(wait / 1000)} 秒后自动重试（${retries}/3）`);
            clearTimeout(timer);
            timer = setTimeout(() => { void retry(true); }, wait);
          }
          return false;
        }
      })();
      inFlight = operation;
      const saved = await operation;
      inFlight = null;
      if (saved && pending) return drain();
      return saved;
    }
    async function initialize() {
      if (!cloud.configured) { announce('local', '本地模式 · 修改保存在本机'); return true; }
      if (initializing) return initializing;
      const operation = (async () => {
        announce('connecting', '正在连接共享曲库…');
        try {
          const cached=storage.getItem('nicokara-library');
          const canReuse=Boolean(!pending&&cached&&baseline?.version&&cloud.loadLibraryUpdate);
          let remote = canReuse ? await cloud.loadLibraryUpdate(baseline.version) : await cloud.loadLibraryState();
          if(remote?.unchanged){
            if(remote.version!==baseline.version)throw new Error('曲库缓存版本不匹配');
            // The cached library was already loaded at startup. Do not validate,
            // render, or write another identical multi-megabyte copy.
            if(!pending){
              const compactBaseline=JSON.stringify({version:baseline.version});
              if(storage.getItem(baselineKey)!==compactBaseline){
                storage.setItem(baselineKey,compactBaseline);
                if(storage.flush)await storage.flush();
              }
              initialized=true;
              announce('synced','已连接云端 · 曲库未变化');
              return true;
            }
            // An edit may have been saved while the version check was in flight.
            remote={version:remote.version,data:JSON.parse(cached)};
          }
          if(remote?.delta){
            if(!changesApi||remote.baseVersion!==baseline?.version)remote=await cloud.loadLibraryState();
            else remote={version:remote.version,data:changesApi.applyDelta(JSON.parse(cached),remote.delta)};
          }
          const remoteVersion = remote?.version ?? null;
          if (pending) {
            // Old clients stored only a version. Recover the exact base from retained server history.
            if (supportsChanges && baseline && !baseline.data && baseline.version !== remoteVersion && cloud.loadLibraryVersion) {
              const old = await cloud.loadLibraryVersion(baseline.version);
              if (old) baseline.data = copy(old.data);
            }
            if (supportsChanges && baseline?.data) {
              initialized = true;
              return drain();
            }
            if ((baseline && baseline.version === remoteVersion) || (!baseline && !remote)) {
              remember(remote);
              initialized = true;
              return drain();
            }
            initialized = true;
            announce('conflict', '云端版本与本机修改不同 · 已保留本机曲库，请处理冲突');
            return false;
          }
          if (remote) await applyRemote(copy(remote.data));
          remember(remote);
          if (storage.flush) await storage.flush();
          initialized = true;
          announce('synced', remote ? '已连接云端 · 当前修改已同步' : '云端暂无曲库 · 当前数据保存在本机');
          return true;
        } catch (error) {
          announce('error', `正在使用本机曲库 · 云端连接失败：${error.message}`);
          return false;
        }
      })();
      initializing = operation;
      const result = await operation;
      initializing = null;
      return result;
    }
    function markDirty() {
      // Retain the exact original data before offline edits need a three-way merge.
      if(!pending&&baseline?.data)storage.setItem(baselineKey,JSON.stringify(baseline));
      pending = true;
      revision++;
      storage.setItem(dirtyKey, '1');
      clearTimeout(timer);
      if (!cloud.configured) {
        if (storage.flush) void storage.flush().then(() => announce('local', '已保存到本机'), error => announce('error', error.message));
        else announce('local', '已保存到本机');
        return;
      }
      if (state.status === 'conflict') return;
      announce('pending', '已保存到本机 · 等待同步');
      timer = setTimeout(() => { if (initialized) void drain(); else void initialize(); }, delay);
    }
    async function retry(automatic = false) {
      clearTimeout(timer);
      if (!automatic) retries = 0;
      if (state.status === 'conflict') return false;
      return initialized ? drain() : initialize();
    }
    async function useRemote(remote) {
      if (inFlight || initializing) throw new Error('同步正在进行，请稍后重试');
      clearTimeout(timer);
      await applyRemote(copy(remote.data));
      remember(remote);
      pending = false;
      storage.removeItem(dirtyKey);
      storage.setItem(baselineKey, JSON.stringify({version:baseline.version}));
      if (storage.flush) await storage.flush();
      initialized = true;
      announce('synced', '已载入最新云端曲库 · 本机原数据已备份');
    }
    async function resolveFields(choices) {
      if (!supportsChanges || !baseline?.data || inFlight || initializing) throw new Error('暂时无法合并，请稍后重试');
      const remote = await cloud.loadLibraryState();
      if (!remote) throw new Error('云端暂无曲库');
      const localData=copy(getLocal());
      const patch = changesApi.diff(baseline.data, localData);
      const merged = changesApi.apply(remote.data, patch);
      for (const issue of merged.conflicts) {
        if(!issue.field){const local=localData[issue.group].find(item=>item.id===issue.id);issue.local=local?{value:local}:{};}
        const key = JSON.stringify([issue.group, issue.id, issue.field]);
        const choice = choices[key];
        // The user approved these exact values, not a newer unseen edit.
        if (!choice || !changesApi.equal(choice.remote, issue.remote) || !changesApi.equal(choice.local, issue.local)) throw new Error('冲突内容已有更新，请关闭并重新打开处理界面');
        const item = merged.data[issue.group].find(item => item.id === issue.id);
        const value = choice.use === 'local' ? issue.local : issue.remote;
        if(!issue.field){const items=merged.data[issue.group],index=items.findIndex(item=>item.id===issue.id);if(Object.prototype.hasOwnProperty.call(value,'value')){if(index<0)items.push(copy(value.value));else items[index]=copy(value.value);}else if(index>=0)items.splice(index,1);continue;}
        if (Object.prototype.hasOwnProperty.call(value, 'value')) item[issue.field] = copy(value.value);
        else delete item[issue.field];
      }
      await applyRemote(merged.data);
      remember(remote);
      storage.setItem(dirtyKey, '1');
      if (storage.flush) await storage.flush();
      pending = true; revision++; initialized = true;
      announce('pending', '已合并到本机 · 正在同步');
      return drain();
    }
    async function inspectConflicts(remote) {
      if (!supportsChanges || !baseline?.data) return [];
      const local=copy(getLocal());return changesApi.apply(remote.data, changesApi.diff(baseline.data, local)).conflicts.map(issue=>{if(issue.field)return issue;const item=local[issue.group].find(item=>item.id===issue.id);return {...issue,local:item?{value:item}:{}};});
    }
    return {initialize, markDirty, retry, useRemote, resolveFields, inspectConflicts, get state() {return state;}};
  }
  window.NicokaraLibrarySync = {create};
})();
