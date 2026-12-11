export function bilibiliPlaybackTarget(
  url: string,
  userAgent: string,
  touchPoints: number,
  platform = "",
) {
  const android =
    /Android/i.test(userAgent) ||
    /Android/i.test(platform) ||
    (/Linux/i.test(userAgent) && touchPoints > 1);
  const ios =
    /iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && touchPoints > 1);
  if (!android && !ios) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    !/(^|\.)bilibili\.com$/i.test(parsed.hostname)
  )
    return undefined;
  const id = parsed.pathname.match(/^\/video\/(BV[a-z0-9]+|av\d+)\/?$/i)?.[1];
  if (!id) return undefined;
  const videoId = /^av/i.test(id) ? id.slice(2) : "BV" + id.slice(2);
  const part = parsed.searchParams.get("p");
  const page = part && /^[1-9]\d*$/.test(part) ? Number(part) : 1;
  const suffix = "?page=" + (page - 1);
  const intent =
    android &&
    /Chrome\//i.test(userAgent) &&
    !/MiuiBrowser|XiaoMi|SamsungBrowser|EdgA|MicroMessenger|QQBrowser|; wv\)/i.test(
      userAgent,
    );
  const app = intent
    ? "intent://video/" +
      videoId +
      suffix +
      "#Intent;scheme=bilibili;package=tv.danmaku.bili;S.browser_fallback_url=" +
      encodeURIComponent(parsed.href) +
      ";end"
    : "bilibili://video/" + videoId + suffix;
  return { app, web: parsed.href, intent };
}
