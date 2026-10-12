// Keep the full library and its sync baseline together, outside localStorage's small quota.
(function () {
  function create({legacy = localStorage, indexed = indexedDB} = {}) {
    const keys = ['nicokara-library', 'nicokara-library-dirty', 'nicokara-library-baseline'];
    let db, values = new Map(), queue = Promise.resolve(), failure = null, writes = 0;
    function commit(snapshot) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction('state', 'readwrite'), store = tx.objectStore('state');
        for (const key of keys) {
          if (snapshot.has(key)) store.put(snapshot.get(key), key);
          else store.delete(key);
        }
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(new Error('本机曲库保存失败，请下载备份并检查设备存储空间'));
      });
    }
    function schedule() {
      const snapshot = new Map(values);
      writes++;
      queue = queue.then(() => commit(snapshot)).then(() => { failure = null; }, error => { failure = error; }).finally(() => { writes--; });
    }
    return {
      async initialize() {
        db = await new Promise((resolve, reject) => {
          const request = indexed.open('nicokara-atlas-library', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('state');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(new Error('无法打开本机曲库存储，请允许网站保存数据'));
        });
        values = await new Promise((resolve, reject) => {
          const tx = db.transaction('state', 'readonly'), result = new Map();
          for (const key of keys) {
            const request = tx.objectStore('state').get(key);
            request.onsuccess = () => { if (request.result !== undefined) result.set(key, request.result); };
          }
          tx.oncomplete = () => resolve(result);
          tx.onabort = tx.onerror = () => reject(new Error('无法读取本机曲库，旧缓存仍保留'));
        });
        if (!values.has('nicokara-library')) {
          for (const key of keys) { const value = legacy.getItem(key); if (value !== null) values.set(key, value); }
          await commit(values);
        }
        // Only remove the legacy copy after the replacement transaction has completed.
        for (const key of keys) legacy.removeItem(key);
      },
      getItem(key) { return values.get(key) ?? null; },
      setItem(key, value) { const text=String(value);if(values.get(key)===text&&!failure)return;values.set(key, text); schedule(); },
      removeItem(key) { if(!values.delete(key))return; schedule(); },
      get saving() { return writes > 0 || failure !== null; },
      async flush() { await queue; if (failure) throw failure; }
    };
  }
  window.NicokaraLibraryStorage = {create};
})();
