import { canonicalVocalUrl } from "@/modules/vocal/classification.js";

// Bilibili 稿件分 P 信息
interface VideoPart {
  page: number;
  cid: number | string;
  part?: string;
  duration?: number;
}
// Bilibili view 接口返回的视频基础信息
interface VideoInfo {
  bvid: string;
  title?: string;
  desc?: string;
  pages?: VideoPart[];
}
// playurl 接口返回的单条 DASH 音频流信息
interface AudioStream {
  id: number | string;
  baseUrl?: string;
  base_url?: string;
  codecs?: string;
  bandwidth?: number;
}
// playurl 接口返回的 DASH 播放信息结构
interface PlayInfo {
  dash?: { audio?: AudioStream[] };
}

// 请求 Bilibili 公开接口及后续下载音频流共用的基础请求头
const headers = {
  "User-Agent": "Mozilla/5.0",
  Referer: "https://www.bilibili.com/",
};

/**
 * 从视频分 P 列表中匹配链接参数 `p` 指定的分 P（默认第 1 P）
 * @param canonical 规范化后的视频 URL 对象
 * @param video 视频基础信息
 * @returns 匹配到的分 P 信息对象
 */
function selectedPart(canonical: URL, video: VideoInfo) {
  const number = Number(canonical.searchParams.get("p") || 1);
  const part = video.pages?.find((entry) => entry.page === number);
  if (!part) throw new Error("视频分P不存在");
  return part;
}

/**
 * 校验并解析规范化后的 Bilibili 视频 URL 对象
 * @param url 原始视频链接
 * @returns 解析后的 URL 实例
 */
function canonicalVideo(url: string) {
  const canonical = canonicalVocalUrl(url);
  if (!canonical) throw new Error("不支持的视频链接");
  return new URL(canonical);
}

/**
 * 校验单条 DASH 音频流域名白名单并转换为 yt-dlp 兼容的 format 描述项
 * @param audio Bilibili 返回的单条音频流对象
 * @returns 合法音频流返回单元素数组，非 HTTPS 或非 bilivideo 域名返回空数组
 */
function downloadFormat(audio: AudioStream) {
  const value = audio.baseUrl || audio.base_url;
  if (!value || !URL.canParse(value)) return [];
  const source = new URL(value);
  // 限制音频流来源必须是 bilivideo.com / bilivideo.cn 的 HTTPS 地址，防止 SSRF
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

/**
 * 组装可供 `yt-dlp --load-info-json` 直接消费的公开音频元信息 JSON
 * @param canonical 规范化后的视频 URL
 * @param video 视频基础信息
 * @param part 目标分 P 信息
 * @param play DASH 播放流信息
 * @returns yt-dlp 兼容的 info JSON 对象
 */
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

/**
 * 通过 Bilibili 公开 view 与 playurl 接口拉取指定分 P 的 DASH 音频流信息（作为 412 回退方案）
 * @param url Bilibili 视频链接（可带 `?p=N`）
 * @param signal 外部取消信号
 * @param fetcher 可选的 HTTP fetch 实现（默认全局 `fetch`）
 * @returns 供 yt-dlp 加载下载的音频信息对象
 */
export async function fetchPublicAudio(
  url: string,
  signal: AbortSignal,
  fetcher = fetch,
) {
  const canonical = canonicalVideo(url);
  const bvid = canonical.pathname.split("/")[2];
  // 单次公开 API 请求限制 15 秒超时，并与外部取消信号联动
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
    // code 非 0 或返回 v_voucher 表示需要风控校验/无法匿名公开访问
    if (body.code !== 0 || body.data?.v_voucher)
      throw new Error("视频不可公开访问或需要验证，请稍后重试");
    return body.data;
  }
  const video = await read<VideoInfo>(
    "/x/web-interface/view?bvid=" + encodeURIComponent(bvid),
  );
  // 按目标分 P 的 cid 拉取播放地址，同一稿件的不同分 P 拥有各自独立的音轨
  const part = selectedPart(canonical, video);
  // fnval=16 请求 DASH 格式以获取纯音频流列表
  const params = new URLSearchParams({
    bvid,
    cid: String(part.cid),
    fnval: "16",
    fnver: "0",
  });
  const play = await read<PlayInfo>("/x/player/playurl?" + params);
  return audioInfo(canonical, video, part, play);
}
