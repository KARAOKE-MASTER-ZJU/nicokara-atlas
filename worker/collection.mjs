import {applyVideoWeight} from './video-weight.mjs';
import {searchPolicy} from './search-policy.mjs';
import {fetchUpstream} from './upstream.mjs';
import {buildVisitorCookie} from './visitor-session.mjs';
import {signSourceQuery} from './source-import.mjs';

const sessions=new WeakMap();
const referer='https://www.bilibili.com/';
const userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
function upstreamError(stage,{httpStatus,upstreamCode,message,hasVoucher=false}={}){
 const rejected=[412,429].includes(httpStatus)||[-352,-412,-509].includes(upstreamCode)||hasVoucher;
 const detail=[httpStatus!=null?'HTTP '+httpStatus:'',upstreamCode!=null?'code '+upstreamCode:'',hasVoucher?'需要验证':'',message||''].filter(Boolean).join(' / ');
 return Object.assign(Error(`${stage}${rejected?'被 B 站风控拦截':'读取失败'}${detail?'：'+detail:''}`),{code:rejected?'BILIBILI_REQUEST_REJECTED':'BILIBILI_UPSTREAM_ERROR',stage,httpStatus,upstreamCode,searchRejected:rejected,retryable:true});
}
export async function readCollection(request, fetcher = fetchUpstream, {policy=searchPolicy}={}) {
 const input=new URL(request.url).searchParams.get('url')||'';
 let link;
 try{link=new URL(input);}catch{return response({message:'请输入 Bilibili 视频链接'},400);}
 const id=/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(link.pathname)?.[1];
 if(!['https:','http:'].includes(link.protocol)||!/(^|\.)bilibili\.com$/i.test(link.hostname)||!id)return response({message:'请输入有效的 Bilibili 视频链接'},400);
 const bulk=new URL(request.url).searchParams.get('bulk')==='1';
 const headers={Referer:referer,'User-Agent':userAgent,Accept:'application/json, text/plain, */*'};
 const run=operation=>bulk?policy.run(operation,request.signal):operation();
 let stage='视频详情';
 const get=async(url,label,{cookie='',anonymousNav=false}={})=>run(async()=>{
  stage=label;
  let upstream;
  try{upstream=await fetcher(url,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)]),headers:{...headers,...(cookie?{Cookie:cookie}:{})}});}
  catch(error){request.signal.throwIfAborted();throw upstreamError(label,{message:error.name==='TimeoutError'?'请求超时':error.message});}
  if(!upstream.ok)throw upstreamError(label,{httpStatus:upstream.status});
  let body;
  try{body=await upstream.json();}catch{throw upstreamError(label,{httpStatus:upstream.status,message:'返回内容不是有效 JSON'});}
  const hasVoucher=!!(body?.data?.v_voucher||upstream.headers.get('x-bili-gaia-vvoucher'));
  if(!body||hasVoucher||(body.code!==0&&!(anonymousNav&&body.code===-101&&body.data?.wbi_img)))throw upstreamError(label,{httpStatus:upstream.status,upstreamCode:body?.code,message:body?.message,hasVoucher});
  return body;
 });
 try{
  const key=/^av/i.test(id)?'aid':'bvid',params={[key]:key==='aid'?id.slice(2):id};
  let result;
  try{result=await get('https://api.bilibili.com/x/web-interface/view?'+new URLSearchParams(params),'视频详情');}
  catch(primary){
   request.signal.throwIfAborted();if(!primary.searchRejected)throw primary;
   try{
    let session=sessions.get(fetcher);
    if(!session||session.expiresAt<=Date.now()){
     const cookies=await run(async()=>{
      stage='匿名访客初始化';
      const home=await fetcher(referer,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)]),headers});
      if(!home.ok)throw upstreamError(stage,{httpStatus:home.status});
      await home.body?.cancel();
      return typeof home.headers.getSetCookie==='function'?home.headers.getSetCookie():[home.headers.get('set-cookie')||''];
     });
     const cookie=await buildVisitorCookie(cookies,async existing=>(await get('https://api.bilibili.com/x/frontend/finger/spi','匿名访客标识',{cookie:existing})).data);
     const nav=await get('https://api.bilibili.com/x/web-interface/nav','视频签名',{cookie,anonymousNav:true});
     session={cookie,images:nav.data.wbi_img,expiresAt:Date.now()+30*60*1000};
     sessions.set(fetcher,session);
    }
    const query=signSourceQuery(params,session.images);
    result=await get('https://api.bilibili.com/x/web-interface/wbi/view?'+query,'签名视频详情',{cookie:session.cookie});
   }catch(error){request.signal.throwIfAborted();sessions.delete(fetcher);error.message=primary.message+'；备用读取失败：'+error.message;throw error;}
  }
  const data=result.data;
  if(!data?.pages?.length||!data.pages.every((p,i)=>Number(p.page)===i+1)||(Number(data.videos)>0&&Number(data.videos)!==data.pages.length))throw Object.assign(Error('视频分P目录不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频分P目录',retryable:true});
  if(!/^BV[0-9A-Za-z]{10}$/.test(data.bvid||'')||(key==='bvid'&&data.bvid.toLowerCase()!==id.toLowerCase())||(key==='aid'&&String(data.aid)!==params.aid)||typeof data.title!=='string'||!data.title.trim())throw Object.assign(Error('视频详情标识或标题不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频详情',retryable:true});
  const tags=bulk?(await get('https://api.bilibili.com/x/tag/archive/tags?bvid='+encodeURIComponent(data.bvid),'视频标签')).data:[];
  if(!Array.isArray(tags)||tags.some(tag=>typeof tag?.tag_name!=='string'))throw Object.assign(Error('视频标签列表不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频标签',retryable:true});
  const play=Number(data.stat?.view)||0,favorites=Number(data.stat?.favorite)||0,publishedDate=Number(data.pubdate)||null;
  return response({item:applyVideoWeight({bvid:data.bvid,title:data.title,metadataComplete:true,tags:tags.map(tag=>tag.tag_name),author:data.owner?.name||'',uploaderId:String(data.owner?.mid||''),play,favorites,publishedDate,parts:data.pages.map(page=>({page:page.page,part:page.part,duration:page.duration}))})});
 }catch(error){
  request.signal.throwIfAborted();
  return response({message:error.message||stage+'读取失败',code:error.code||'BILIBILI_UPSTREAM_ERROR',stage:error.stage||stage,httpStatus:error.httpStatus,upstreamCode:error.upstreamCode,retryable:error.retryable!==false},502);
 }
}
function response(data,status=200){return Response.json(data,{status,headers:{'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});}
