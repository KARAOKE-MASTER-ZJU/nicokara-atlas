// Public video/play metadata fallback; yt-dlp still performs the audio download.
import { canonicalVocalUrl } from "./classification.js";
interface VideoInfo {
  bvid: string;
  title?: string;
  desc?: string;
  pages?: {
    page: number;
    cid: number | string;
    part?: string;
    duration?: number;
  }[];
}
interface PlayInfo {
  dash?: {
    audio?: {
      id: number | string;
      baseUrl?: string;
      base_url?: string;
      codecs?: string;
      bandwidth?: number;
    }[];
  };
}
const headers = {
  "User-Agent": "Mozilla/5.0",
  Referer: "https://www.bilibili.com/",
};
export function publicAudioInfo(url: string, video: VideoInfo, play: PlayInfo) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  const page = Number(new URL(canonical).searchParams.get("p") || 1),
    part = video.pages?.find((p) => p.page === page);
  if (!part) throw new Error("视频分P不存在");
  const formats = (play.dash?.audio || []).flatMap((audio) => {
    try {
      const source = new URL((audio.baseUrl || audio.base_url)!);
      if (
        source.protocol !== "https:" ||
        !["bilivideo.com", "bilivideo.cn"].some(
          (domain) =>
            source.hostname === domain ||
            source.hostname.endsWith("." + domain),
        )
      )
        return [];
      return [
        {
          format_id: String(audio.id),
          url: source.href,
          ext: "m4a",
          vcodec: "none",
          acodec: audio.codecs || "mp4a.40.2",
          abr: audio.bandwidth ? audio.bandwidth / 1000 : undefined,
        },
      ];
    } catch {
      return [];
    }
  });
  if (!formats.length) throw new Error("未取得可公开下载的音频");
  return {
    id: video.bvid + "_" + page,
    title: [video.title, part.part].filter(Boolean).join(" / "),
    description: video.desc || "",
    duration: part.duration,
    webpage_url: canonical,
    extractor: "BilibiliPublicAudio",
    formats,
    http_headers: headers,
  };
}
export async function fetchPublicAudio(
  url: string,
  signal: AbortSignal,
  fetcher = fetch,
) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  const bvid = new URL(canonical).pathname.split("/")[2];
  async function read<T>(endpoint: string): Promise<T> {
    const response = await fetcher("https://api.bilibili.com" + endpoint, {
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok)
      throw new Error("公开音频接口暂不可用：HTTP " + response.status);
    const data = (await response.json()) as {
      code: number;
      data?: { v_voucher?: unknown };
    };
    if (data.code !== 0 || data.data?.v_voucher)
      throw new Error("视频不可公开访问或需要验证，请稍后重试");
    return data.data as T;
  }
  const video = await read<VideoInfo>(
    "/x/web-interface/view?bvid=" + encodeURIComponent(bvid),
  );
  const page = Number(new URL(canonical).searchParams.get("p") || 1),
    part = video.pages?.find((p) => p.page === page);
  if (!part) throw new Error("视频分P不存在");
  const play = await read<PlayInfo>(
    "/x/player/playurl?" +
      new URLSearchParams({
        bvid,
        cid: String(part.cid),
        fnval: "16",
        fnver: "0",
      }),
  );
  return publicAudioInfo(canonical, video, play);
}
