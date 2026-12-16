"""人声检测工作程序：外挂在本站之外，自己读曲库、挑人声还没判断（vocal = unknown）的资源、下载音频打分、判定，
把有把握的 On / Off 通过本站统一的写入接口设好；每个检测过的资源把结果和分数（拿不准、失败也记）存在本站
给这个 Key 的存储里（换机器不丢）。拿不准的每轮会按当前阈值用存下来的分数再判一次，判得出就直接改，不下载。

  ATLAS_URL=https://… ATLAS_API_KEY=atk_… python worker.py

API Key 要在本站「导入」页添加工作程序时勾上「人声检测」。只主动连本站，不开端口。环境变量见 README.md。
"""
import gzip
import json
import os
import signal
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

from download import Rejected
from scoring import POLICY, POLICIES, classify

VERSION = "0.6.0"
HEARTBEAT_SECONDS = 60
RETRY_SECONDS = 30
STATE = "checks"
# 下载或推理失败的隔多久再试、最多试几次
RETRY_AFTER = timedelta(hours=24)
MAX_ATTEMPTS = 3
SAVE_EVERY = 10


class Atlas:
    """调本站接口（Authorization: Bearer atk_…）。"""

    def __init__(self, url, key):
        self.url = url.rstrip("/")
        self.key = key

    def call(self, method, path, body=None, timeout=60, compress=False):
        data = None if body is None else json.dumps(body).encode()
        headers = {
            "Authorization": "Bearer " + self.key,
            "User-Agent": "atlas-vocal-worker/" + VERSION,
        }
        if data:
            headers["Content-Type"] = "application/json"
            if compress:  # 一份存储可以有 8 MB，压缩后再传，免得撞上请求体上限
                data = gzip.compress(data)
                headers["Content-Encoding"] = "gzip"
        request = urllib.request.Request(
            self.url + path,
            data=data,
            method=method,
            headers=headers,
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


def check(status, body, what):
    if status >= 300:
        raise RuntimeError(f"{what}失败：HTTP {status} {(body or {}).get('message', '')}")
    return body


def now():
    return datetime.now(timezone.utc)


def load_state(atlas):
    """{资源 id: {result: on | off | undecided | failed, model, at, mean, attempts}}；第一次运行时为空"""
    status, body = atlas.call("GET", "/api/workers/storage/" + STATE)
    if status == 404:
        return {}
    return check(status, body, "读状态")["value"]


def save_state(atlas, state):
    check(*atlas.call("PUT", "/api/workers/storage/" + STATE, {"value": state}, compress=True), "存状态")


def pick(videos, state, at=None, policy=POLICY):
    """挑要检测的资源，并清掉资源已经不在曲库的记录（分 P 没了、被排除了这些，不会再读到）；
    人声已经判断过的记录不删，分数留着以后按分数重新定阈值。"""
    at = at or now()
    listed = {video["id"] for video in videos}
    for key in [key for key in state if key not in listed]:
        del state[key]
    todo = []
    for video in videos:
        if video.get("vocal") != "unknown" or not video.get("available", True):
            continue
        duration = video.get("durationSec")
        if duration is not None and not policy["minDuration"] <= duration <= policy["maxDuration"]:
            continue
        key = video["id"]
        seen = state.get(key)
        if seen and seen.get("model") == policy["model"]:
            # 判定过的不重查：拿不准的留给人，已经交上去的（on / off）也不用再看。
            # 人把它改回未标注也一样装没看见，要重查就删掉这份存储或者换模型。
            if seen.get("result") != "failed":
                continue
            if seen.get("attempts", 0) >= MAX_ATTEMPTS:
                continue
            if at - datetime.fromisoformat(seen["at"]) < RETRY_AFTER:
                continue
        todo.append({"id": key, "bvid": video["bvid"], "cid": video["cid"], "page": video.get("page", 1)})
    return todo


def restate(videos, state, policy=POLICY):
    """拿不准、但按现在的阈值能判出来的记录：只用存下来的分数和资源时长重判，不重新下载。

    只处理同一模型下 result 为 undecided 的记录。已经交上去的 on / off 不碰，人把它改回
    未标注也一样（换阈值前就有的约定：人改回去就不再查）。"""
    candidates = []
    for video in videos:
        if video.get("vocal") != "unknown" or not video.get("available", True):
            continue
        seen = state.get(video["id"])
        if not seen or seen.get("model") != policy["model"] or seen.get("result") != "undecided":
            continue
        mean = seen.get("mean")
        if classify(mean, video.get("durationSec"), policy):
            candidates.append({
                "id": video["id"], "bvid": video["bvid"], "cid": video["cid"],
                "page": video.get("page", 1), "mean": mean,
                "durationSec": video.get("durationSec"),
            })
    return candidates


class Halted(Exception):
    """这一轮已被 B 站拒绝，预取的下一个不再请求。"""


def batch_progress(total=0):
    return {
        "state": "running" if total else "idle",
        "startedAt": now().isoformat() if total else None,
        "total": total, "done": 0,
        "on": 0, "off": 0, "undecided": 0, "failed": 0,
    }

def process(atlas, todo, state, fetch, score, stop, tick=lambda progress, force=False: None, relabel=(), policy=POLICY):
    """先按存下来的分数把拿不准的记录重新归类（不下载），再逐个下载、打分、判定；推理这一个时
    已在下载下一个（下载只用一个线程）。B 站拒绝时这一轮停下：剩下的不再请求，被拒的这条不记
    失败，下一轮再读。"""
    from concurrent.futures import ThreadPoolExecutor

    halted = threading.Event()

    def guarded(item):
        # 下载只有一个线程：被拒时在这里就标记，排在后面的预取发请求前一定看得到
        if halted.is_set():
            raise Halted()
        try:
            return fetch(item)
        except Rejected:
            halted.set()
            raise

    relabel = list(relabel)
    progress = batch_progress(len(todo) + len(relabel))
    tick(progress, force=True)
    # 拿不准的记录先按当前阈值重新判一遍：判得出就直接改人声，不下载
    for candidate in relabel:
        if stop.is_set():
            break
        label = classify(candidate.get("mean"), candidate.get("durationSec"), policy)
        if not label:
            continue
        try:
            check(*atlas.call("PATCH", "/api/videos/" + candidate["id"], {"vocal": label}), "改人声")
        except Exception as error:  # 写不进去就留着，下一轮再判
            print(f"按分数重判 {candidate['bvid']} 失败：{error}", flush=True)
            break
        seen = state.get(candidate["id"]) or {}
        state[candidate["id"]] = {**seen, "result": label}
        progress[label] += 1
        progress["done"] += 1
        print(f"[{progress['done']}/{progress['total']}] {candidate['bvid']} P{candidate['page']} 按分数重判为 {label}", flush=True)
        if progress["done"] % SAVE_EVERY == 0:
            save_state(atlas, state)
            tick(progress, force=True)
    with ThreadPoolExecutor(1) as downloads:
        pending = downloads.submit(guarded, todo[0]) if todo else None
        for index, item in enumerate(todo):
            if stop.is_set():
                break
            tick(progress)
            started = time.time()
            current = pending
            pending = downloads.submit(guarded, todo[index + 1]) if index + 1 < len(todo) else None
            cleanup = None
            try:
                cleanup, audio = current.result()
                result = score(audio, policy)
                label = classify(result.get("mean"), result.get("durationSec"), policy)
                if label:
                    check(*atlas.call("PATCH", "/api/videos/" + item["id"], {"vocal": label}), "改人声")
                    state[item["id"]] = {
                        "result": label, "model": policy["model"], "at": now().isoformat(),
                        "mean": result.get("mean"), "coverage": result.get("coverage"),
                    }
                    progress[label] += 1
                    note = label
                else:
                    state[item["id"]] = {
                        "result": "undecided", "model": policy["model"], "at": now().isoformat(),
                        "mean": result.get("mean"), "coverage": result.get("coverage"),
                    }
                    progress["undecided"] += 1
                    note = "拿不准，留给人"
            except Rejected as error:  # 被 B 站拒绝：不算在这条资源头上
                progress["state"] = "paused"
                note = f"被 B 站拒绝（{error}），这一轮停下，下一轮再读"
            except Exception as error:  # 下载或推理失败：记下来，隔天再试
                seen = state.get(item["id"]) or {}
                attempts = seen.get("attempts", 0) + 1 if seen.get("result") == "failed" else 1
                state[item["id"]] = {"result": "failed", "model": policy["model"], "at": now().isoformat(), "attempts": attempts, "error": str(error)[:200]}
                progress["failed"] += 1
                note = "失败：" + (str(error)[:120] or type(error).__name__)
            finally:
                if cleanup:
                    cleanup()
            print(f"[{progress['done'] + 1}/{progress['total']}] {item['bvid']} P{item['page']} {note} ({time.time() - started:.1f}s)", flush=True)
            if progress["state"] == "paused":
                break
            progress["done"] += 1
            if progress["done"] % SAVE_EVERY == 0 and progress["done"] < len(todo):
                save_state(atlas, state)
                tick(progress, force=True)
        if pending:  # 停下时预取的那个不用了
            try:
                cleanup, _ = pending.result()
                cleanup()
            except Exception:
                pass
    save_state(atlas, state)
    if progress["state"] == "running":
        progress["state"] = "idle"
    tick(progress, force=True)
    return progress["done"]


def run(atlas, fetch, score, stop, poll_seconds=900, policy=POLICY, once=False):
    """常驻：心跳；每隔一段时间读一次曲库，有要检测的就做；连不上本站就过一会儿再试。"""
    last_beat = None
    progress = batch_progress()

    def beat(current=None, force=False):
        nonlocal last_beat, progress
        if current is not None:
            progress = current
        if force or last_beat is None or time.monotonic() - last_beat >= HEARTBEAT_SECONDS:
            body = {"version": VERSION, "capabilities": [], "vocal": progress.copy()}
            check(*atlas.call("POST", "/api/workers/heartbeat", body), "心跳")
            last_beat = time.monotonic()

    while not stop.is_set():
        try:
            beat()
            library = check(*atlas.call("GET", "/api/library", timeout=120), "读曲库")
            state = load_state(atlas)
            videos = library.get("videos", [])
            todo = pick(videos, state, policy=policy)
            relabel = restate(videos, state, policy=policy)
            if todo or relabel:
                print(f"要检测 {len(todo)} 个资源，按分数重判 {len(relabel)} 个", flush=True)
                process(atlas, todo, state, fetch, score, stop, beat, relabel, policy)
            else:
                save_state(atlas, state)
                if progress["total"]:
                    beat(batch_progress(), force=True)
            if once:
                break
        except (OSError, RuntimeError) as error:
            progress = batch_progress()
            last_beat = None
            print(f"连接本站失败：{error}；{RETRY_SECONDS} 秒后重试", flush=True)
            stop.wait(RETRY_SECONDS)
            continue
        # 等下一轮，期间照常心跳
        deadline = time.time() + poll_seconds
        while not stop.is_set() and time.time() < deadline:
            try:
                beat()
            except (OSError, RuntimeError):
                pass
            stop.wait(min(HEARTBEAT_SECONDS, max(0, deadline - time.time())))


def main():
    url, key = os.environ.get("ATLAS_URL"), os.environ.get("ATLAS_API_KEY")
    if not url or not key:
        sys.exit("请设置 ATLAS_URL 和 ATLAS_API_KEY")
    arguments = sys.argv[1:]
    unknown = [argument for argument in arguments if argument != "--once"]
    if unknown:
        sys.exit("用法：python worker.py [--once]")
    once = "--once" in arguments
    name = os.environ.get("VOCAL_MODEL", "panns")
    if name not in POLICIES:
        sys.exit(f"未知的 VOCAL_MODEL：{name}（可选 {'、'.join(POLICIES)}）")
    policy = POLICIES[name]
    if name == "kim":
        from kim import Analyzer
    else:
        from analyze import Analyzer
    from download import download_audio

    configured_threads = os.environ.get("VOCAL_THREADS")
    analyzer = Analyzer(threads=int(configured_threads)) if configured_threads else Analyzer()
    # 两次下载开始之间至少隔几秒，别给 B 站太大压力
    interval = float(os.environ.get("VOCAL_INTERVAL_SECONDS", "2"))
    last = [0.0]

    def fetch(item):
        wait = last[0] + interval - time.time()
        if wait > 0:
            time.sleep(wait)
        last[0] = time.time()
        directory = tempfile.TemporaryDirectory(prefix="atlas-vocal-")
        try:
            return directory.cleanup, download_audio(item["bvid"], item["cid"], directory.name)
        except BaseException:
            directory.cleanup()
            raise

    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    print(
        f"人声检测工作程序 {VERSION}（{policy['model']}）已启动，连接 {url}"
        + ("，跑一轮就退出" if once else ""),
        flush=True,
    )
    run(
        Atlas(url, key), fetch, analyzer.analyze, stop,
        float(os.environ.get("VOCAL_POLL_SECONDS", "900")),
        policy=policy, once=once,
    )


if __name__ == "__main__":
    main()
