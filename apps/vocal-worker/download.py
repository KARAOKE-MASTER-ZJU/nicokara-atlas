"""按资源的 bvid 和 cid 读 B 站播放地址接口，把码率最高的音轨下载到临时目录（只要音轨，不读视频页）。"""
import http.client
import json
import shutil
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PLAYURL = "https://api.bilibili.com/x/player/playurl"
# 和本站的 B 站请求出口（packages/bilibili/src/gateway.ts）一致
REFERER = "https://www.bilibili.com/"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"
TIMEOUT = 25
# 和本站判定「被 B 站拒绝」的规则一致
REJECTED_STATUS = (412, 429)
REJECTED_CODES = (-352, -412, -509)
VOUCHER_HEADER = "x-bili-gaia-vvoucher"


class Rejected(Exception):
    """B 站拒绝了这次请求：这一轮停下，不算在资源头上。"""


def request(url):
    headers = {"Referer": REFERER, "User-Agent": USER_AGENT}
    # 境外机器连的是 B 站海外音频 CDN，它只接受分段请求：不带 Range 的整段下载回 567 / 403。
    # bytes=0- 拿到的仍是整个文件（206），和播放器的请求一样；国内 CDN 也照常返回
    if not url.startswith(PLAYURL + "?"):
        headers["Range"] = "bytes=0-"
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=TIMEOUT)


def send(open_url, url):
    """发一个请求；B 站拒绝时抛 Rejected，其他失败照常抛出。"""
    try:
        response = open_url(url)
    except urllib.error.HTTPError as error:
        if error.code in REJECTED_STATUS or (error.headers and error.headers.get(VOUCHER_HEADER)):
            raise Rejected(f"HTTP {error.code}") from error
        raise
    if response.headers.get(VOUCHER_HEADER):
        response.close()
        raise Rejected("需要验证")
    return response


def audio_urls(data):
    """dash.audio 里码率最高的那条音轨的地址：主地址在前，备用地址在后。"""
    tracks = ((data or {}).get("dash") or {}).get("audio") or []
    if not tracks:
        raise RuntimeError("播放地址接口没有返回音轨")
    best = max(tracks, key=lambda track: track.get("bandwidth") or 0)
    urls = [best.get("baseUrl") or best.get("base_url"), *(best.get("backupUrl") or best.get("backup_url") or [])]
    urls = [url for url in urls if url]
    if not urls:
        raise RuntimeError("音轨没有下载地址")
    return urls


def download_audio(bvid, cid, directory, open_url=request):
    query = urllib.parse.urlencode({"bvid": bvid, "cid": cid, "fnval": 16})
    with send(open_url, PLAYURL + "?" + query) as response:
        body = json.load(response)
    if body.get("code") in REJECTED_CODES or (body.get("data") or {}).get("v_voucher"):
        raise Rejected(f"code {body.get('code')}")
    if body.get("code") != 0:
        raise RuntimeError(f"播放地址接口返回 code {body.get('code')} {body.get('message') or ''}".strip())
    path = Path(directory) / "source.m4a"
    errors = []
    # 主地址被拒绝时不换备用地址，直接停下
    for url in audio_urls(body.get("data")):
        try:
            with send(open_url, url) as response, open(path, "wb") as file:
                shutil.copyfileobj(response, file)
            return path
        except (OSError, http.client.HTTPException) as error:
            errors.append(str(error) or type(error).__name__)
    raise RuntimeError("音频下载失败：" + "；".join(errors))
