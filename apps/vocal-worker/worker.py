"""人声检测工作程序：连本站领「人声检测」任务，下载音频跑 PANNs，把分数交回本站。

  ATLAS_URL=https://… ATLAS_API_KEY=atk_… python worker.py

API Key 要在本站「导入」页添加工作程序时勾上「人声检测」。工作程序只主动连本站，不开端口。
判定（On / Off / 拿不准）在本站，这里只算分数。环境变量见 README.md。
"""
import json
import os
import signal
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

VERSION = "0.2.0"
MODEL_NAME = "panns-mobilenetv2"  # 与 analyze.MODEL_NAME 一致；不 import analyze，免得测试要装 onnxruntime
KIND = "vocal"
HEARTBEAT_SECONDS = 60
CLAIM_WAIT_SECONDS = 25
RETRY_SECONDS = 30


class Atlas:
    """调本站接口（Authorization: Bearer atk_…）。"""

    def __init__(self, url, key):
        self.url = url.rstrip("/")
        self.key = key

    def call(self, method, path, body=None, timeout=60):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            self.url + path,
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self.key,
                "User-Agent": "atlas-vocal-worker/" + VERSION,
                **({"Content-Type": "application/json"} if data else {}),
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                text = response.read().decode()
                return response.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as error:
            text = error.read().decode("utf-8", "replace")
            try:
                return error.code, json.loads(text)
            except ValueError:
                return error.code, {"message": text[:300]}


class JobLost(Exception):
    """任务已经不归这个工作程序（超时被收回等），放弃剩下的。"""


def check(status, body, what):
    if status == 409 and (body or {}).get("code") == "JOB_LOST":
        raise JobLost()
    if status >= 300:
        raise RuntimeError(f"{what}失败：HTTP {status} {(body or {}).get('message', '')}")
    return body


def process(atlas, job, fetch, score, stop):
    """逐个资源打分、交结果、报进度；推理这一个的同时下载下一个。全部做完报结束。

    fetch(url) 下载音频，返回 (清理函数, 文件路径)；score(path, policy) 打分。
    下载只用一个线程，所以对 B 站同一时间仍只有一个下载。
    """
    from concurrent.futures import ThreadPoolExecutor

    videos = job["params"].get("videos", [])
    policy = job["params"]["policy"]
    path = "/api/workers/jobs/" + job["id"]
    if policy.get("model") != MODEL_NAME:
        # 本站的阈值是按别的模型定的：不能用这里的分数，报失败等更新
        check(*atlas.call("PATCH", path, {"status": "failed", "error": f"模型不一致：本站要 {policy.get('model')}，这里是 {MODEL_NAME}，请更新工作程序"}), "报结束")
        return
    done = 0
    with ThreadPoolExecutor(1) as downloads:
        pending = downloads.submit(fetch, videos[0]["url"]) if videos else None
        for index, video in enumerate(videos):
            if stop.is_set():
                break
            started = time.time()
            current = pending
            pending = downloads.submit(fetch, videos[index + 1]["url"]) if index + 1 < len(videos) else None
            cleanup = None
            try:
                cleanup, audio = current.result()
                result = score(audio, policy)
            except Exception as error:  # 下载或推理失败：交给本站记下，隔天再试
                result = {"error": str(error)[:300] or type(error).__name__}
            finally:
                if cleanup:
                    cleanup()
            check(
                *atlas.call("POST", "/api/vocal/results", {"jobId": job["id"], "results": [{"videoId": video["id"], **result}]}),
                "交结果",
            )
            done += 1
            check(*atlas.call("PATCH", path, {"progress": {"done": done, "total": len(videos)}}), "报进度")
            label = result.get("error") or f"mean={result.get('mean')} coverage={result.get('coverage')}"
            print(f"[{done}/{len(videos)}] {video['url']} {label} ({time.time() - started:.1f}s)", flush=True)
        if pending:  # 停下时预取的那个不用了
            try:
                cleanup, _ = pending.result()
                cleanup()
            except Exception:
                pass
    if done < len(videos):
        check(*atlas.call("PATCH", path, {"status": "failed", "error": "工作程序已停止"}), "报结束")
    else:
        check(*atlas.call("PATCH", path, {"status": "done", "progress": {"done": done, "total": len(videos)}}), "报结束")


def run(atlas, fetch, score, stop):
    """常驻：心跳、长轮询领任务、执行；连不上本站就过一会儿再试。"""
    last_beat = 0.0
    while not stop.is_set():
        try:
            if time.time() - last_beat >= HEARTBEAT_SECONDS:
                check(*atlas.call("POST", "/api/workers/heartbeat", {"version": VERSION, "capabilities": [KIND]}), "心跳")
                last_beat = time.time()
            status, job = atlas.call("POST", "/api/workers/jobs/claim", {"wait": CLAIM_WAIT_SECONDS}, timeout=CLAIM_WAIT_SECONDS + 15)
            if status == 204 or not job:
                continue
            check(status, job, "领任务")
            print(f"领到任务 {job['id']}：{job['label']}", flush=True)
            try:
                process(atlas, job, fetch, score, stop)
            except JobLost:
                print("任务已被收回，放弃", flush=True)
        except (OSError, RuntimeError) as error:
            print(f"连接本站失败：{error}；{RETRY_SECONDS} 秒后重试", flush=True)
            stop.wait(RETRY_SECONDS)


def main():
    url, key = os.environ.get("ATLAS_URL"), os.environ.get("ATLAS_API_KEY")
    if not url or not key:
        sys.exit("请设置 ATLAS_URL 和 ATLAS_API_KEY")
    from analyze import Analyzer
    from download import download_audio

    analyzer = Analyzer(threads=int(os.environ.get("VOCAL_THREADS", "2")))
    # 两次下载开始之间至少隔几秒，别给 B 站太大压力
    interval = float(os.environ.get("VOCAL_INTERVAL_SECONDS", "2"))
    last = [0.0]

    def fetch(url):
        wait = last[0] + interval - time.time()
        if wait > 0:
            time.sleep(wait)
        last[0] = time.time()
        directory = tempfile.TemporaryDirectory(prefix="atlas-vocal-")
        try:
            return directory.cleanup, download_audio(url, directory.name)
        except BaseException:
            directory.cleanup()
            raise

    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    print(f"人声检测工作程序 {VERSION} 已启动，连接 {url}", flush=True)
    run(Atlas(url, key), fetch, analyzer.analyze, stop)


if __name__ == "__main__":
    main()
