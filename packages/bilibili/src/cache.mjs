export function createMemorySearchStorage(){
 const entries=new Map();
 return {
  get:async key=>entries.get(key),
  put:async(key,data)=>{entries.set(key,data);},
  delete:async key=>{entries.delete(key);}
 };
}

// ECS keeps a bounded cache. The local proxy uses expiry to prune its entries.
export function createResponseCache({maxEntries=Infinity,pruneExpired=false}={}){
 const entries=new Map();
 return {
  async match(request){
   const entry=entries.get(request.url);
   if(entry&&entry.expires>Date.now())return entry.response.clone();
   if(entry&&pruneExpired)entries.delete(request.url);
  },
  async put(request,response){
   if(entries.size>=maxEntries)entries.delete(entries.keys().next().value);
   const seconds=Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control')||'')?.[1]||600);
   if(pruneExpired)for(const [key,entry] of entries)if(entry.expires<=Date.now())entries.delete(key);
   entries.set(request.url,{expires:Date.now()+seconds*1000,response:new Response(await response.arrayBuffer(),response)});
  }
 };
}
