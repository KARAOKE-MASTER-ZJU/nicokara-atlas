// Public video/play metadata fallback; yt-dlp still performs the audio download.
import {canonicalVocalUrl} from './vocal-jobs.mjs';
const headers={'User-Agent':'Mozilla/5.0','Referer':'https://www.bilibili.com/'};
export function publicAudioInfo(url,video,play){
 const canonical=canonicalVocalUrl(url);if(!canonical)throw new Error('不支持的视频链接');
 const page=Number(new URL(canonical).searchParams.get('p')||1),part=video.pages?.find(p=>p.page===page);
 if(!part)throw new Error('视频分P不存在');
 const formats=(play.dash?.audio||[]).flatMap(audio=>{
  try{const source=new URL(audio.baseUrl||audio.base_url);if(source.protocol!=='https:'||!['bilivideo.com','bilivideo.cn'].some(domain=>source.hostname===domain||source.hostname.endsWith('.'+domain)))return [];
   return [{format_id:String(audio.id),url:source.href,ext:'m4a',vcodec:'none',acodec:audio.codecs||'mp4a.40.2',abr:audio.bandwidth?audio.bandwidth/1000:undefined}];
  }catch{return [];}
 });
 if(!formats.length)throw new Error('未取得可公开下载的音频');
 return {id:video.bvid+'_'+page,title:[video.title,part.part].filter(Boolean).join(' / '),description:video.desc||'',duration:part.duration,webpage_url:canonical,extractor:'BilibiliPublicAudio',formats,http_headers:headers};
}
export async function fetchPublicAudio(url,signal,fetcher=fetch){
 const canonical=canonicalVocalUrl(url);if(!canonical)throw new Error('不支持的视频链接');
 const bvid=new URL(canonical).pathname.split('/')[2];
 async function read(endpoint){
  const response=await fetcher('https://api.bilibili.com'+endpoint,{headers,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
  if(!response.ok)throw new Error('公开音频接口暂不可用：HTTP '+response.status);
  const data=await response.json();if(data.code!==0||data.data?.v_voucher)throw new Error('视频不可公开访问或需要验证，请稍后重试');return data.data;
 }
 const video=await read('/x/web-interface/view?bvid='+encodeURIComponent(bvid));
 const page=Number(new URL(canonical).searchParams.get('p')||1),part=video.pages?.find(p=>p.page===page);
 if(!part)throw new Error('视频分P不存在');
 const play=await read('/x/player/playurl?'+new URLSearchParams({bvid,cid:String(part.cid),fnval:'16',fnver:'0'}));
 return publicAudioInfo(canonical,video,play);
}
