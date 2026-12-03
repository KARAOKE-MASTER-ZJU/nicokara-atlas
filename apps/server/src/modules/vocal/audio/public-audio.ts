import { canonicalVocalUrl } from "@/modules/vocal/classification.js";

interface VideoPart {
  page: number;
  cid: number | string;
  part?: string;
  duration?: number;
}
interface VideoInfo {
  bvid: string;
  title?: string;
  desc?: string;
  pages?: VideoPart[];
}
interface AudioStream {
  id: number | string;
  baseUrl?: string;
  base_url?: string;
  codecs?: string;
  bandwidth?: number;
}
interface PlayInfo {
  dash?: { audio?: AudioStream[] };
}

const headers = {
  "User-Agent": "Mozilla/5.0",
  Referer: "https://www.bilibili.com/",
};

function selectedPart(canonical: URL, video: VideoInfo) {
  const number = Number(canonical.searchParams.get("p") || 1);
  const part = video.pages?.find((entry) => entry.page === number);
  if (!part) throw new Error("视频分P不存在");
  return part;
}

function canonicalVideo(url: string) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  return new URL(canonical);
}

function downloadFormat(audio: AudioStream) {
  const value = audio.baseUrl || audio.base_url;
  if (!value || !URL.canParse(value)) return [];
  const source = new URL(value);
  const allowed = ["bilivideo.com", "bilivideo.cn"].some(
    (domain) =>
      source.hostname === domain || source.hostname.endsWith("." + domain),
  );
  if (source.protocol !== "https:" || !allowed) return [];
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
}

function audioInfo(
  canonical: URL,
  video: VideoInfo,
  part: VideoPart,
  play: PlayInfo,
) {
  const formats = (play.dash?.audio || []).flatMap(downloadFormat);
  if (!formats.length) throw new Error("未取得可公开下载的音频");
  return {
    id: video.bvid + "_" + part.page,
    title: [video.title, part.part].filter(Boolean).join(" / "),
    description: video.desc || "",
    duration: part.duration,
    webpage_url: canonical.href,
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
  const canonical = canonicalVideo(url);
  const bvid = canonical.pathname.split("/")[2];
  async function read<T>(endpoint: string) {
    const response = await fetcher("https://api.bilibili.com" + endpoint, {
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok)
      throw new Error("公开音频接口暂不可用：HTTP " + response.status);
    const body = (await response.json()) as {
      code: number;
      data: T & { v_voucher?: unknown };
    };
    if (body.code !== 0 || body.data?.v_voucher)
      throw new Error("视频不可公开访问或需要验证，请稍后重试");
    return body.data;
  }
  const video = await read<VideoInfo>(
    "/x/web-interface/view?bvid=" + encodeURIComponent(bvid),
  );
  // Use this part's cid: different parts of one video have separate audio.
  const part = selectedPart(canonical, video);
  const params = new URLSearchParams({
    bvid,
    cid: String(part.cid),
    fnval: "16",
    fnver: "0",
  });
  const play = await read<PlayInfo>("/x/player/playurl?" + params);
  return audioInfo(canonical, video, part, play);
}
