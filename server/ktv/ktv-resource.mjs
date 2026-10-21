const fail = (message, code, status=409) => Object.assign(new Error(message),{status,code});
export function createKtvResourceVerifier(fetcher=fetch) {
  return async link => {
    const parsed=new URL(link), id=parsed.pathname.match(/\/video\/(BV[a-zA-Z0-9]{10}|av\d+)/)?.[1];
    if(!id) throw fail('资源链接无效，未加入房间','KTV_RESOURCE_INVALID');
    const query=new URLSearchParams(id.startsWith('BV')?{bvid:id}:{aid:id.slice(2)});
    let response,data;
    try {
      response=await fetcher('https://api.bilibili.com/x/web-interface/view?'+query,{redirect:'error',signal:AbortSignal.timeout(10000),headers:{'User-Agent':'Mozilla/5.0','Referer':'https://www.bilibili.com/'}});
      data=await response.json();
    } catch { throw fail('暂时无法确认资源有效性，请稍后重试，未加入房间','KTV_RESOURCE_UNVERIFIED',502); }
    if(response.status===404 || (response.ok && [-404,62002,62004,62012].includes(data?.code))) throw fail('B 站资源已失效或不可访问，未加入房间','KTV_RESOURCE_INVALID');
    if(!response.ok || data.code!==0 || !data.data) throw fail('B 站暂时无法确认资源有效性，请稍后重试，未加入房间','KTV_RESOURCE_UNVERIFIED',502);
    if(typeof data.data.state==='number' && data.data.state!==0) throw fail('B 站资源当前不可播放，未加入房间','KTV_RESOURCE_INVALID');
    const pages=data.data.pages;
    if(!Array.isArray(pages)||!pages.length) throw fail('无法确认视频分 P，请稍后重试，未加入房间','KTV_RESOURCE_UNVERIFIED',502);
    const page=Number(parsed.searchParams.get('p')||1);
    if(!pages.some(item=>Number(item.page)===page && Number(item.cid)>0)) throw fail('所选视频分 P 不存在或已失效，未加入房间','KTV_RESOURCE_INVALID');
  };
}
