// Mobile playback uses a user-initiated app route; desktop links retain browser behavior.
function bilibiliPlaybackTarget(url, userAgent = navigator.userAgent, touchPoints = navigator.maxTouchPoints || 0, platform = navigator.userAgentData?.platform || '') {
    const android = /Android/i.test(userAgent) || /Android/i.test(platform) || (/Linux/i.test(userAgent) && touchPoints > 1);
    const ios = /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && touchPoints > 1);
    if (!android && !ios) return null;
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (!['http:', 'https:'].includes(parsed.protocol) || !/(^|\.)bilibili\.com$/i.test(parsed.hostname)) return null;
    const id = parsed.pathname.match(/^\/video\/(BV[a-z0-9]+|av\d+)\/?$/i)?.[1];
    if (!id) return null;
    const videoId = /^av/i.test(id) ? id.slice(2) : 'BV' + id.slice(2);
    const page = parsed.searchParams.get('p');
    // The official mobile site uses zero-based app pages; web p is one-based.
    const webPage = page && /^[1-9]\d*$/.test(page) ? Number(page) : 1;
    const suffix = '?page=' + (webPage - 1);
    const scheme = 'bilibili://video/' + videoId + suffix;
    // Chrome handles an unavailable app through the encoded HTTPS fallback.
    const intent = android && /Chrome\//i.test(userAgent) && !/MiuiBrowser|XiaoMi|SamsungBrowser|EdgA|MicroMessenger|QQBrowser|; wv\)/i.test(userAgent);
    return {web: parsed.href, app: intent ? 'intent://video/' + videoId + suffix + '#Intent;scheme=bilibili;package=tv.danmaku.bili;S.browser_fallback_url=' + encodeURIComponent(parsed.href) + ';end' : scheme, intent};
}
function bindBilibiliAppLinks() {
    root.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const link = event.target.closest('a.song-play-link, a.video-edit-link, a.play');
        if (!link || !root.contains(link)) return;
        if (link.dataset?.resourceDisabled === 'true') {
            event.preventDefault(); event.stopPropagation();
            if (typeof showEditNotice === 'function') showEditNotice('资源不可用，无法跳转或点歌');
            return;
        }
        const target = bilibiliPlaybackTarget(link.dataset?.bilibiliWebUrl || link.href);
        if (!target) return;
        event.stopPropagation();
        if (target.intent) {
            event.preventDefault(); window.location.assign(target.app);
        } else {
            // Preserve the real user-click navigation for browsers that reject JS app launches.
            link.dataset.bilibiliWebUrl = target.web;
            link.href = target.app;
            link.target = '_self';
        }
    }, {capture: true});
}
