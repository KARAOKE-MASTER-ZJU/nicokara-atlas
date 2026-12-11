"""用 yt-dlp 下载一个 B 站分 P 的音频到临时目录（只要音轨，不要视频）。"""
import os
from pathlib import Path


def download_audio(url, directory):
    import yt_dlp

    options = {
        "format": "bestaudio/best",
        "outtmpl": str(Path(directory) / "source.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "socket_timeout": 25,
        "retries": 2,
        "http_headers": {"Referer": "https://www.bilibili.com/"},
    }
    cookies = os.environ.get("BILIBILI_COOKIES")
    if cookies:
        options["cookiefile"] = cookies
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=True)
        path = Path(ydl.prepare_filename(info))
    if not path.exists():
        found = sorted(Path(directory).glob("source.*"))
        if not found:
            raise RuntimeError("没有下载到音频")
        path = found[0]
    return path
