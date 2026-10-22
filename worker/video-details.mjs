import {fetchUpstream} from './upstream.mjs';
import {buildVisitorCookie} from './visitor-session.mjs';
import {signSourceQuery} from './source-import.mjs';
const sessions=new WeakMap();
const detailRoutes=new WeakMap();
const primaryRetryMs=30*60*1000;
const referer='https://www.bilibili.com/';
const userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
function upstreamError(stage,{httpStatus,upstreamCode,message,hasVoucher=false}={}){
 const rejected=[412,429].includes(httpStatus)||[-352,-412,-509].includes(upstreamCode)||hasVoucher;
 const detail=[httpStatus!=null?'HTTP '+httpStatus:'',upstreamCode!=null?'code '+upstreamCode:'',hasVoucher?'需要验证':'',message||''].filter(Boolean).join(' / ');
 return Object.assign(Error(`${stage}${rejected?'被 B 站风控拦截':'读取失败'}${detail?'：'+detail:''}`),{code:rejected?'BILIBILI_REQUEST_REJECTED':'BILIBILI_UPSTREAM_ERROR',stage,httpStatus,upstreamCode,searchRejected:rejected,retryable:true});
}
export function createVideoReader({fetcher=fetchUpstream,signal,run=operation=>operation(),timeoutMs=15000,now=Date.now}={}){
 let route=detailRoutes.get(fetcher);
 if(!route){route={retryAt:0,probing:false};detailRoutes.set(fetcher,route);}
 const headers={Referer:referer,'User-Agent':userAgent,Accept:'application/json, text/plain, */*'};
 const options=cookie=>({redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs),headers:{...headers,...(cookie?{Cookie:cookie}:{})}});
 const get=async(url,label,{cookie='',anonymousNav=false,allowedCodes=[]}={})=>run(async()=>{
  let upstream;
  try{upstream=await fetcher(url,options(cookie));}
  catch(error){signal?.throwIfAborted();throw upstreamError(label,{message:error.name==='TimeoutError'?'请求超时':error.message});}
  if(!upstream.ok)throw upstreamError(label,{httpStatus:upstream.status});
  let body;try{body=await upstream.json();}catch{signal?.throwIfAborted();throw upstreamError(label,{httpStatus:upstream.status,message:'返回内容不是有效 JSON'});}
  const hasVoucher=!!(body?.data?.v_voucher||upstream.headers?.get?.('x-bili-gaia-vvoucher'));
  if(!body||hasVoucher||(body.code!==0&&!allowedCodes.includes(body.code)&&!(anonymousNav&&body.code===-101&&body.data?.wbi_img)))throw upstreamError(label,{httpStatus:upstream.status,upstreamCode:body?.code,message:body?.message,hasVoucher});
  return body;
 });
 const details=async(id,{allowUnavailable=false}={})=>{
  signal?.throwIfAborted();
  const key=/^av/i.test(id)?'aid':'bvid',params={[key]:key==='aid'?id.slice(2):id};
  const allowedCodes=allowUnavailable?[62012,-404,62002,62004]:[];
  let primary;
  // Remember an endpoint rejection across readers/videos, independently of the
  // visitor session. Once due, only one caller probes the ordinary endpoint.
  if(route.retryAt<=now()&&!route.probing){
   const probing=route.retryAt>0;
   if(probing)route.probing=true;
   try{
    const body=await get('https://api.bilibili.com/x/web-interface/view?'+new URLSearchParams(params),'视频详情',{allowedCodes});
    route.retryAt=0;return body;
   }catch(error){
    signal?.throwIfAborted();if(!error.searchRejected)throw error;
    primary=error;route.retryAt=now()+primaryRetryMs;
   }finally{if(probing)route.probing=false;}
  }
  try{
    let session=sessions.get(fetcher);
    if(!session||session.expiresAt<=now()){
     const cookies=await run(async()=>{
      const home=await fetcher(referer,options());
      if(!home.ok)throw upstreamError('匿名访客初始化',{httpStatus:home.status});
      await home.body?.cancel();
      return typeof home.headers.getSetCookie==='function'?home.headers.getSetCookie():[home.headers.get('set-cookie')||''];
     });
     const cookie=await buildVisitorCookie(cookies,async existing=>(await get('https://api.bilibili.com/x/frontend/finger/spi','匿名访客标识',{cookie:existing})).data);
     const nav=await get('https://api.bilibili.com/x/web-interface/nav','视频签名',{cookie,anonymousNav:true});
     session={cookie,images:nav.data.wbi_img,expiresAt:now()+30*60*1000};sessions.set(fetcher,session);
    }
    return await get('https://api.bilibili.com/x/web-interface/wbi/view?'+signSourceQuery(params,session.images),'签名视频详情',{cookie:session.cookie,allowedCodes});
  }catch(error){signal?.throwIfAborted();sessions.delete(fetcher);if(primary)error.message=primary.message+'；备用读取失败：'+error.message;throw error;}
 };
 return {get,details};
}
