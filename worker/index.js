import {createBilibiliClient,toResponse} from '@atlas/bilibili';

const bilibili=createBilibiliClient();

/** @type {import('@atlas/bilibili').SearchCache} */
const searchCache={
 async match(key){return (await caches.default.match(new Request(key)))?.json();},
 async put(key,result){await caches.default.put(new Request(key),toResponse(result));}
};

/** @type {import('./types.js').Handler} */
export default {
 async fetch(request,env,context){
  if(new URL(request.url).pathname==='/api/health'){
   return new Response(JSON.stringify({service:'nicokara-atlas',success:true}),{
    headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}
   });
  }
  const response=await bilibili.fetch(request,{
   cache:searchCache,
   waitUntil(promise){context.waitUntil(promise);}
  });
  return response||env.ASSETS.fetch(request);
 }
};
