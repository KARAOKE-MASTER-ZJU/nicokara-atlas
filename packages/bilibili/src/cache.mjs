export function createMemorySearchStorage(){
 const entries=new Map();
 return {
  get:async key=>entries.get(key),
  put:async(key,data)=>{entries.set(key,data);},
  delete:async key=>{entries.delete(key);}
 };
}

// ECS keeps a bounded cache. The local proxy also prunes expired entries.
export function createSearchCache({maxEntries=Infinity,pruneExpired=false}={}){
 const entries=new Map();
 return {
  async match(key){
   const entry=entries.get(key);
   if(entry&&entry.expires>Date.now())return structuredClone(entry.body);
   if(entry&&pruneExpired)entries.delete(key);
  },
  async put(key,result){
   if(entries.size>=maxEntries)entries.delete(entries.keys().next().value);
   const seconds=Number(/max-age=(\d+)/.exec(result.headers['Cache-Control']||'')?.[1]||600);
   if(pruneExpired)for(const [name,entry] of entries)if(entry.expires<=Date.now())entries.delete(name);
   entries.set(key,{expires:Date.now()+seconds*1000,body:structuredClone(result.body)});
  }
 };
}
