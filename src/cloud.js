(function () {
  const config = window.NICOKARA_CLOUD_CONFIG || {};
  if (config.provider === 'ecs') {
    const apiBase = String(config.apiBase || '').replace(/\/$/, '');
    async function libraryRequestBody(body) {
      if(typeof body!=='string'||body.length<256*1024)return {body};
      const bytes=new TextEncoder().encode(body),wireLimit=8*1024*1024;
      const tooLarge=()=>Object.assign(new Error('本次修改超过同步大小限制，请减少单次操作或拆分导入；本机修改已保留'),{status:413,code:'REQUEST_TOO_LARGE'});
      if(bytes.length>64*1024*1024)throw tooLarge();
      if(bytes.length>=1024*1024&&typeof CompressionStream==='function'){
        const zipped=await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        if(zipped.byteLength>wireLimit)throw tooLarge();
        return {body:zipped,headers:{'Content-Encoding':'gzip'}};
      }
      if(bytes.length>wireLimit)throw tooLarge();
      return {body};
    }
    async function ecsRequest(path, options = {}, token = '') {
      try {
        if(path.startsWith('/library')&&options.body){const prepared=await libraryRequestBody(options.body);options={...options,...prepared,headers:{...options.headers,...prepared.headers}};}
        const activeToken=path.startsWith('/admin/')?token:userToken||token;
        const response = await fetch(`${apiBase}/api${path}`, {signal: AbortSignal.timeout(path.startsWith('/library') ? 60000 : 20000), credentials: 'include', ...options, headers: {'Content-Type': 'application/json', ...(activeToken ? {Authorization: `Bearer ${activeToken}`} : {}), ...options.headers}});
        if(response.status===413)throw Object.assign(new Error('本次修改超过服务器大小限制，请减少单次操作或拆分导入；本机修改已保留'),{status:413,code:'REQUEST_TOO_LARGE'});
        let body;
        try { body = await response.json(); }
        catch (error) {
          if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error;
          throw Object.assign(new Error('服务器响应不完整，请稍后重试'), {code: 'BAD_RESPONSE', retryable: true});
        }
        if (!response.ok) throw Object.assign(new Error(body?.message || `请求失败 (${response.status})`), {status: response.status, code: body?.code, conflicts: body?.conflicts, retryable: [502, 503, 504].includes(response.status)});
        return body;
      } catch (error) {
        if (error.name === 'TimeoutError' || error.name === 'AbortError') throw Object.assign(new Error('网络响应超时，本机修改已保留'), {code: 'REQUEST_TIMEOUT', retryable: true});
        if (error instanceof TypeError) throw Object.assign(new Error('网络连接中断，本机修改已保留'), {code: 'REQUEST_NETWORK', retryable: true});
        throw error;
      }
    }
    let userToken = '';
    const acceptSession = session => {userToken = session.access_token; return session;};
    window.NikoCloud = {
      getSchedules: () => ecsRequest('/schedules'),
      saveSchedule: input => ecsRequest('/schedules',{method:'POST',body:JSON.stringify(input)}),
      controlSchedule: (id,action) => ecsRequest('/schedules',{method:'POST',body:JSON.stringify({id,action})}),
      controlSubscriptions: action => ecsRequest('/schedules',{method:'POST',body:JSON.stringify({scope:'subscriptions',action})}),
      configured: true,
      loginUsername: async (username,password) => acceptSession(await ecsRequest('/users/login',{method:'POST',body:JSON.stringify({username,password})})),
      registerUsername: async (username,password) => acceptSession(await ecsRequest('/users/register',{method:'POST',body:JSON.stringify({username,password})})),
      changePassword: async (oldPassword,newPassword) => acceptSession(await ecsRequest('/users/password',{method:'POST',body:JSON.stringify({oldPassword,newPassword})},userToken)),
      logout: async () => {try {await ecsRequest('/users/logout',{method:'POST',body:'{}'},userToken);}finally{userToken='';}},
      restoreUserSession: () => ecsRequest('/users/session',{},userToken),
      getFavorites: () => ecsRequest('/favorites',{},userToken),
      getFavoriteCollections: () => ecsRequest('/favorite-collections',{},userToken),
      changeFavoriteCollections: input => ecsRequest('/favorite-collections',{method:'POST',body:JSON.stringify(input)},userToken),
      getResourcePreferences: () => ecsRequest('/resource-preferences',{},userToken),
      setResourcePreference: (trackId,videoId) => ecsRequest('/resource-preferences',{method:'POST',body:JSON.stringify({trackId,videoId})},userToken),
      setFavorite: (username,itemId,enabled) => ecsRequest('/favorites',{method:'POST',body:JSON.stringify({itemId,enabled})},userToken),
      setFavoritesBatch: (itemIds,enabled) => ecsRequest('/favorites/batch',{method:'POST',body:JSON.stringify({itemIds,enabled})},userToken),
      loginAdmin: (email, password) => ecsRequest('/admin/login', {method: 'POST', body: JSON.stringify({email, password})}),
      isAdmin: async token => (await ecsRequest('/admin/session', {}, token)).admin,
      loadLibraryState: () => ecsRequest('/library'),
      loadLibraryUpdate: version => ecsRequest('/library?since=' + encodeURIComponent(version)),
      loadLibraryVersion: version => ecsRequest('/library?version=' + encodeURIComponent(version)),
      saveLibraryChanges: async (changes, token, baseline) => {
        const compact = Boolean(baseline?.data && window.NicokaraLibraryChanges);
        const result = await ecsRequest('/library', {method: 'PATCH', body: JSON.stringify({changes, ...(compact ? {compact: true, baseVersion: baseline.version} : {})})}, token);
        if (result?.delta) {
          if (!compact || result.baseVersion !== baseline.version) throw new Error('同步增量基准不匹配，本机修改已保留');
          return {version: result.version, data: window.NicokaraLibraryChanges.applyDelta(baseline.data, result.delta)};
        }
        return result;
      },
      startResourceSearch: (trackIds,token) => ecsRequest('/resource-jobs',{method:'POST',body:JSON.stringify({trackIds})},token),
      cancelResourceSearch: (id,token) => ecsRequest('/resource-jobs',{method:'POST',body:JSON.stringify({action:'cancel',id})},token),
      deleteFinishedTasks: (kind,ids,token) => ecsRequest(({resource:'/resource-jobs',check:'/resource-checks',vocal:'/vocal-jobs'})[kind],{method:'POST',body:JSON.stringify({action:'dismiss',ids})},token),
      pauseResourceSearch: (id,paused,token) => ecsRequest('/resource-jobs',{method:'POST',body:JSON.stringify({action:paused?'pause':'resume',id})},token),
      getResourceSearch: () => ecsRequest('/resource-jobs'),
      startResourceCheck: (videoIds,token) => ecsRequest('/resource-checks',{method:'POST',body:JSON.stringify({videoIds})},token),
      getResourceChecks: () => ecsRequest('/resource-checks'),
      pauseResourceCheck: (id,paused,token) => ecsRequest('/resource-checks',{method:'POST',body:JSON.stringify({action:paused?'pause':'resume',id})},token),
      cancelResourceCheck: (id,token) => ecsRequest('/resource-checks',{method:'POST',body:JSON.stringify({action:'cancel',id})},token),
      startVocalJob: (videoIds,token,relabel=false) => ecsRequest('/vocal-jobs',{method:'POST',body:JSON.stringify({videoIds,relabel})},token),
      getVocalJobs: () => ecsRequest('/vocal-jobs'),
      pauseVocalJob: (id,paused,token) => ecsRequest('/vocal-jobs',{method:'POST',body:JSON.stringify({action:paused?'pause':'resume',id})},token),
      cancelVocalJob: (id,token) => ecsRequest('/vocal-jobs',{method:'POST',body:JSON.stringify({action:'cancel',id})},token),
      startManualResourceImport: (manualImport,token) => ecsRequest('/resource-jobs',{method:'POST',body:JSON.stringify({manualImport})},token),
      startResourceImport: (source,token) => ecsRequest('/resource-jobs',{method:'POST',body:JSON.stringify({source})},token),
      getImportReviews: page => ecsRequest('/import-reviews?page='+encodeURIComponent(page||1)),
      resolveImportReview: (input,token) => ecsRequest('/import-reviews',{method:'POST',body:JSON.stringify(input)},token),
      saveLibrary: (data, token, expectedVersion) => {
        if (expectedVersion === undefined) throw new Error('尚未读取云端版本，不能保存');
        return ecsRequest('/library', {method: 'PUT', body: JSON.stringify({data, expectedVersion})}, token);
      }
    };
    return;
  }
  const base = String(config.supabaseUrl || '').replace(/\/$/, '');
  const anonKey = String(config.supabaseAnonKey || '');
  const configured = Boolean(base && anonKey);
  const headers = (token, extra = {}) => ({
    apikey: anonKey,
    Authorization: `Bearer ${token || anonKey}`,
    'Content-Type': 'application/json',
    ...extra
  });
  async function request(path, options = {}, token = '') {
    if (!configured) throw new Error('云端服务尚未配置');
    const response = await fetch(`${base}${path}`, {signal: AbortSignal.timeout(20000), ...options, headers: headers(token, options.headers)});
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(body?.message || body?.error_description || body?.hint || `请求失败 (${response.status})`);
      error.status = response.status;
      error.code = body?.code;
      throw error;
    }
    return body;
  }
  async function rpc(name, body, token = '') {
    return request(`/rest/v1/rpc/${name}`, {method: 'POST', body: JSON.stringify(body || {})}, token);
  }
  window.NikoCloud = {
    configured,
    async loginUsername(username) {
      const rows = await rpc('login_username', {p_username: username});
      return Array.isArray(rows) ? rows[0] : rows;
    },
    async getFavorites(username) {
      const rows = await rpc('get_user_favorites', {p_username: username});
      return (rows || []).map(row => row.item_id);
    },
    async setFavorite(username, itemId, enabled) {
      await rpc('set_user_favorite', {p_username: username, p_item_id: itemId, p_enabled: enabled});
    },
    async loginAdmin(email, password) {
      return request('/auth/v1/token?grant_type=password', {method: 'POST', body: JSON.stringify({email, password})});
    },
    async isAdmin(token) {
      const rows = await request('/rest/v1/admin_users?select=user_id&limit=1', {}, token);
      return Array.isArray(rows) && rows.length > 0;
    },
    async loadLibraryState() {
      const rows = await request('/rest/v1/library_state?id=eq.main&select=data,updated_at&limit=1');
      return rows?.[0] ? {data: rows[0].data, version: rows[0].updated_at} : null;
    },
    async saveLibrary(library, token, expectedVersion) {
      if (expectedVersion === undefined) throw new Error('尚未读取云端版本，不能保存');
      const conflict = () => Object.assign(new Error('云端曲库已有更新，本机修改已保留'), {code: 'LIBRARY_CONFLICT'});
      // Match the exact server timestamp atomically. A strictly increasing timestamp avoids reusing a version.
      const updatedAt = new Date(Math.max(Date.now(), expectedVersion ? Date.parse(expectedVersion) + 1 : 0)).toISOString();
      const filter = new URLSearchParams({id: 'eq.main', updated_at: `eq.${expectedVersion}`, select: 'data,updated_at'});
      let rows;
      try {
        rows = await request(expectedVersion === null ? '/rest/v1/library_state?select=data,updated_at' : `/rest/v1/library_state?${filter}`, {
          method: expectedVersion === null ? 'POST' : 'PATCH',
          headers: {Prefer: 'return=representation'},
          body: JSON.stringify(expectedVersion === null ? {id: 'main', data: library, updated_at: updatedAt} : {data: library, updated_at: updatedAt})
        }, token);
      } catch (error) {
        if (error.status === 409 || error.code === '23505') throw conflict();
        throw error;
      }
      if (!rows?.length) throw conflict();
      return {data: rows[0].data, version: rows[0].updated_at};
    }
  };
})();
