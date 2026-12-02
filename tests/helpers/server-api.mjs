import {createHttpApp} from '../../server/dist/http/app.js';

// Reuse the production Fastify plugins while an integration test supplies
// its own DB or upstream fixture. Socket contracts are exercised separately.
export function createApi(pool,options={}){
  const app=createHttpApp(pool,{...options,logger:false});
  return async request=>{
    const url=new URL(request.url), headers=Object.fromEntries(request.headers);
    headers.host??=url.host;
    headers['x-forwarded-proto']??=url.protocol.slice(0,-1);
    const payload=request.body?Buffer.from(await request.arrayBuffer()):undefined;
    const response=await app.inject({method:request.method,url:url.pathname+url.search,headers,payload});
    const outgoing=new Headers();
    for(const [key,values] of Object.entries(response.headers)){
      for(const value of Array.isArray(values)?values:[values])if(value!=null)outgoing.append(key,String(value));
    }
    return new Response(response.rawPayload.length?response.rawPayload:null,{status:response.statusCode,headers:outgoing});
  };
}
