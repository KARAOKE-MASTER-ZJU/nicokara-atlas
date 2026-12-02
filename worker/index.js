import {createBilibiliClient} from '@atlas/bilibili';

const bilibili=createBilibiliClient();

/** @type {import('./types.js').Handler} */
export default {
 async fetch(request,env,context){
  if(new URL(request.url).pathname==='/api/health'){
   return new Response(JSON.stringify({service:'nicokara-atlas',success:true}),{
    headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}
   });
  }
  const response=await bilibili.fetch(request,{
   get cache(){return caches.default;},
   waitUntil(promise){context.waitUntil(promise);}
  });
  return response||env.ASSETS.fetch(request);
 }
};
