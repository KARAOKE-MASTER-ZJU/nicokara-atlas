import {applyVideoWeight} from './video-weight.mjs';
import {searchPolicy} from './search-policy.mjs';
import {fetchUpstream} from './upstream.mjs';
import {createVideoReader} from './video-details.mjs';

export async function readCollection(request, fetcher = fetchUpstream, {policy=searchPolicy}={}) {
 const input=new URL(request.url).searchParams.get('url')||'';
 let link;
 try{link=new URL(input);}catch{return response({message:'请输入 Bilibili 视频链接'},400);}
 const id=/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(link.pathname)?.[1];
 if(!['https:','http:'].includes(link.protocol)||!/(^|\.)bilibili\.com$/i.test(link.hostname)||!id)return response({message:'请输入有效的 Bilibili 视频链接'},400);
 const bulk=new URL(request.url).searchParams.get('bulk')==='1';
 const run=operation=>bulk?policy.run(operation,request.signal):operation();
 const {get,details}=createVideoReader({fetcher,signal:request.signal,run});
 try{
  const key=/^av/i.test(id)?'aid':'bvid',params={[key]:key==='aid'?id.slice(2):id};
  const result=await details(id);
  const data=result.data;
  if(!data?.pages?.length||!data.pages.every((p,i)=>Number(p.page)===i+1)||(Number(data.videos)>0&&Number(data.videos)!==data.pages.length))throw Object.assign(Error('视频分P目录不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频分P目录',retryable:true});
  if(!/^BV[0-9A-Za-z]{10}$/.test(data.bvid||'')||(key==='bvid'&&data.bvid.toLowerCase()!==id.toLowerCase())||(key==='aid'&&String(data.aid)!==params.aid)||typeof data.title!=='string'||!data.title.trim())throw Object.assign(Error('视频详情标识或标题不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频详情',retryable:true});
  const tags=bulk&&new URL(request.url).searchParams.get('manual')!=='1'?(await get('https://api.bilibili.com/x/tag/archive/tags?bvid='+encodeURIComponent(data.bvid),'视频标签')).data:[];
  if(!Array.isArray(tags)||tags.some(tag=>typeof tag?.tag_name!=='string'))throw Object.assign(Error('视频标签列表不完整，请稍后重试'),{code:'VIDEO_METADATA_INCOMPLETE',stage:'视频标签',retryable:true});
  const play=Number(data.stat?.view)||0,favorites=Number(data.stat?.favorite)||0,publishedDate=Number(data.pubdate)||null;
  return response({item:applyVideoWeight({bvid:data.bvid,title:data.title,metadataComplete:true,tags:tags.map(tag=>tag.tag_name),author:data.owner?.name||'',uploaderId:String(data.owner?.mid||''),play,favorites,publishedDate,parts:data.pages.map(page=>({page:page.page,part:page.part,duration:page.duration}))})});
 }catch(error){
  request.signal.throwIfAborted();
  return response({message:error.message||'视频详情读取失败',code:error.code||'BILIBILI_UPSTREAM_ERROR',stage:error.stage||'视频详情',httpStatus:error.httpStatus,upstreamCode:error.upstreamCode,retryable:error.retryable!==false},502);
 }
}
function response(data,status=200){return Response.json(data,{status,headers:{'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});}
