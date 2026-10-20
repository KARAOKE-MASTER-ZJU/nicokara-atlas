import {applyVideoWeight} from './video-weight.mjs';
import {searchPolicy} from './search-policy.mjs';
import {fetchUpstream} from './upstream.mjs';
export async function readCollection(request, fetcher = fetchUpstream, {policy=searchPolicy}={}) {
  const input = new URL(request.url).searchParams.get('url') || '';
  let link;
  try { link = new URL(input); } catch { return response({message:'请输入 Bilibili 视频链接'},400); }
  const id = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(link.pathname)?.[1];
  if (!['https:','http:'].includes(link.protocol) || !/(^|\.)bilibili\.com$/i.test(link.hostname) || !id) return response({message:'请输入有效的 Bilibili 视频链接'},400);
  try {
    const bulk=new URL(request.url).searchParams.get('bulk')==='1';
    const get=async url=>{
      const operation=async()=>{
        const upstream=await fetcher(url,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)]),headers:{Referer:'https://www.bilibili.com/','User-Agent':'Mozilla/5.0'}});
        if(!upstream.ok)throw Object.assign(Error('视频读取失败：HTTP '+upstream.status),{searchRejected:[412,429].includes(upstream.status)});
        const body=await upstream.json();
        if(!upstream.ok||body.code!==0||body.data?.v_voucher)throw Object.assign(Error('视频或标签无法读取'),{searchRejected:[412,429].includes(upstream.status)||[-352,-412].includes(body.code)||!!body.data?.v_voucher});
        return body;
      };
      return bulk?policy.run(operation,request.signal):operation();
    };
    const key = /^av/i.test(id) ? 'aid' : 'bvid';
    const result = await get(`https://api.bilibili.com/x/web-interface/view?${key}=${encodeURIComponent(key === 'aid' ? id.slice(2) : id)}`);
    if (result.code !== 0 || !result.data?.pages?.length) throw new Error('视频不存在或无法读取');
    const data = result.data;
    if(!data.pages.every((p,i)=>Number(p.page)===i+1)||(Number(data.videos)>0&&Number(data.videos)!==data.pages.length))throw Error('视频分P目录不完整');
    const tags=bulk?(await get(`https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(data.bvid)}`)).data:[];
    if(bulk&&!Array.isArray(tags))throw Error('标签列表不完整');
    const play = Number(data.stat?.view) || 0, favorites = Number(data.stat?.favorite) || 0, publishedDate = Number(data.pubdate) || null;
    return response({item:applyVideoWeight({bvid:data.bvid,title:data.title,metadataComplete:true,tags:tags.map(tag=>tag.tag_name),author:data.owner?.name || '',uploaderId:String(data.owner?.mid || ''),play,favorites,publishedDate,parts:data.pages.map(page=>({page:page.page,part:page.part,duration:page.duration}))})});
  } catch { return response({message:'无法读取视频，请稍后重试或检查视频是否公开'},502); }
}
function response(data,status=200) { return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}}); }
