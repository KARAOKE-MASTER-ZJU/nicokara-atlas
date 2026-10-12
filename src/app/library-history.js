// Full snapshots and small list metadata have separate stores.
(function(){
  const policy={maxSnapshots:20,maxBytes:128*1024*1024};
  const keep=(position,bytes)=>position===1||(position<=policy.maxSnapshots&&bytes<=policy.maxBytes);
  const metadata=(snapshot,id)=>({id,createdAt:snapshot.createdAt,reason:snapshot.reason,summary:snapshot.summary,bytes:new Blob([JSON.stringify(snapshot.data)]).size});
  function prune(tx){
    let position=0,bytes=0;
    const request=tx.objectStore('summaries').openCursor(null,'prev');
    request.onsuccess=()=>{
      const cursor=request.result;if(!cursor)return;
      position++;bytes+=cursor.value.bytes||0;
      if(!keep(position,bytes)){tx.objectStore('versions').delete(cursor.key);cursor.delete();}
      cursor.continue();
    };
  }
  function open(){
    return new Promise((resolve,reject)=>{
      let blocked=false;
      const request=indexedDB.open('nicokara-atlas-history',2);
      request.onupgradeneeded=()=>{
        const db=request.result,tx=request.transaction;
        if(!db.objectStoreNames.contains('versions'))db.createObjectStore('versions',{keyPath:'id',autoIncrement:true});
        const summaries=db.createObjectStore('summaries',{keyPath:'id'});
        // Migrate one snapshot at a time instead of loading the entire old history.
        const cursor=tx.objectStore('versions').openCursor();
        cursor.onsuccess=()=>{const row=cursor.result;if(!row)return;summaries.put(metadata(row.value,row.key));row.continue();};
      };
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>{blocked=true;reject(new Error('请关闭其他旧版网页后重试版本历史'));};
      request.onsuccess=()=>{
        const db=request.result;if(blocked){db.close();return;}db.onversionchange=()=>db.close();
        const tx=db.transaction(['versions','summaries'],'readwrite');prune(tx);
        tx.oncomplete=()=>resolve(db);
        tx.onabort=tx.onerror=()=>{db.close();reject(tx.error||new Error('版本历史整理失败'));};
      };
    });
  }
  async function save(snapshot){
    const db=await open();
    try{await new Promise((resolve,reject)=>{
      const tx=db.transaction(['versions','summaries'],'readwrite');
      const request=tx.objectStore('versions').add(snapshot);
      request.onsuccess=()=>{tx.objectStore('summaries').put(metadata(snapshot,request.result));prune(tx);};
      tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error||new Error('本机备份保存失败'));
    });}finally{db.close();}
  }
  async function query(store,method,key){
    const db=await open();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction(store,'readonly'),request=tx.objectStore(store)[method](key);
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });}finally{db.close();}
  }
  window.NicokaraHistory={open,save,policy,keep,list:async()=>(await query('summaries','getAll')).sort((a,b)=>b.id-a.id),read:id=>query('versions','get',Number(id)),has:async()=>(await query('summaries','count'))>0};
})();
