"""人声检测工作程序：外挂在本站之外，自己读待检测候选（公开、可用、人声还没判断的资源）、下载音频打分、判定，
每条分数按模型写回资源。有把握时同时写回 On / Off，拿不准的每轮用现有分数按当前阈值重判。
Key 存储保留失败记录，供隔天重试。

  ATLAS_URL=https://… ATLAS_API_KEY=atk_… python worker.py

API Key 要在本站「导入」页添加工作程序时勾上「人声检测」。只主动连本站，不开端口。环境变量见 README.md。
"""
import gc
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
import zlib
from datetime import datetime, timedelta, timezone

from download import Rejected
from scoring import KIM_POLICY, POLICY, POLICIES, classify

VERSION = "0.6.0"
HEARTBEAT_SECONDS = 60
RETRY_SECONDS = 30
STATE = "checks"
# 下载或推理失败的隔多久再试、最多试几次
RETRY_AFTER = timedelta(hours=24)
MAX_ATTEMPTS = 3
SAVE_EVERY = 10


def response_bytes(response):
    data = response.read()
    if response.headers.get("Content-Encoding", "").strip().lower() == "gzip":
        try:
            return gzip.decompress(data)
        except (EOFError, zlib.error) as error:
            raise OSError("本站返回的 gzip 数据损坏") from error
    return data


class Atlas:
    """调本站接口（Authorization: Bearer atk_…）。"""

    def __init__(self, url, key):
        self.url = url.rstrip("/")
        self.key = key

    def call(self, method, path, body=None, timeout=60, compress=False):
        data = None if body is None else json.dumps(body).encode()
        headers = {
            "Authorization": "Bearer " + self.key,
            "Accept-Encoding": "gzip",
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
                text = response_bytes(response).decode()
                return response.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as error:
            with error:
                text = response_bytes(error).decode("utf-8", "replace")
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
    """首次读取可能含旧分数，迁移后只保留失败重试记录。"""
    status, body = atlas.call("GET", "/api/workers/storage/" + STATE)
    if status == 404:
        return {}
    return check(status, body, "读状态")["value"]


def save_state(atlas, state):
    check(*atlas.call("PUT", "/api/workers/storage/" + STATE, {"value": state}, compress=True), "存状态")


def score_entry(values, at, label=None):
    entry = {"mean": values.get("mean"), "at": at}
    if values.get("coverage") is not None:
        entry["coverage"] = values["coverage"]
    if label in ("on", "off"):
        entry["result"] = label
    return entry

def migrate_scores(atlas, videos, state, stop, beat):
    """分批迁移旧分数。全部成功后才清理原存储，重试优先保留资源上已有的分数。"""
    if all(entry["result"] == "failed" for entry in state.values()):
        return state
    by_id = {video["id"]: video for video in videos}
    changes = []
    failures = {}
    for key, old in state.items():
        if old["result"] == "failed":
            failures[key] = old
            continue
        model = old["model"]
        video = by_id.get(key, {})
        if model in video.get("vocalScores", {}):
            continue
        entry = score_entry(old, old["at"], old["result"])
        change = {"type": "video.update", "id": key, "data": {"vocalScores": {model: entry}}}
        if "updatedAt" in video:
            change["expected"] = video["updatedAt"]
        changes.append(change)

    for start in range(0, len(changes), 100):
        batch = changes[start:start + 100]
        while batch:
            if stop.is_set():
                return state
            beat()
            status, body = atlas.call("POST", "/api/changes", {"changes": batch})
            # 已删除的资源无法再写入。整批已回滚，去掉这一条再提交其余的。
            if status == 404 and body.get("code") == "NOT_FOUND" and "index" in body:
                batch.pop(body["index"])
                continue
            saved = check(status, body, "迁移人声分数")["records"]
            for record in saved:
                if record["id"] in by_id:
                    by_id[record["id"]].update(record)
            break
    save_state(atlas, failures)
    return failures

def eligible(video, policy):
    if video.get("vocal") != "unknown" or not video.get("available", True):
        return False
    duration = video.get("durationSec")
    if duration is not None and not policy["minDuration"] <= duration <= policy["maxDuration"]:
        return False
    return policy["model"] != KIM_POLICY["model"] or POLICY["model"] in video.get("vocalScores", {})

def pick(videos, state, at=None, policy=POLICY):
    """PANNs 先检测，Kim 只补查已有 PANNs 分数、仍未标注的资源。"""
    at = at or now()
    model = policy["model"]
    listed = {video["id"]: video for video in videos}
    for key, failure in list(state.items()):
        if key not in listed or failure["model"] in listed[key].get("vocalScores", {}):
            del state[key]
    todo = []
    for video in videos:
        if not eligible(video, policy) or model in video.get("vocalScores", {}):
            continue
        seen = state.get(video["id"])
        if seen and seen["model"] == model:
            if seen.get("attempts", 0) >= MAX_ATTEMPTS:
                continue
            if at - datetime.fromisoformat(seen["at"]) < RETRY_AFTER:
                continue
        target = {"id": video["id"], "bvid": video["bvid"], "cid": video["cid"], "page": video.get("page", 1)}
        if "updatedAt" in video:
            target["updatedAt"] = video["updatedAt"]
        todo.append(target)
    return todo

def restate(videos, policy=POLICY):
    """仅重判还没给出过结论的分数，保留人工改回的未标注状态。"""
    candidates = []
    for video in videos:
        if not eligible(video, policy):
            continue
        entry = video.get("vocalScores", {}).get(policy["model"])
        if not entry or entry.get("result"):
            continue
        label = classify(entry["mean"], video.get("durationSec"), policy)
        if label:
            candidates.append((video, entry, label))
    return candidates

def write_score(atlas, item, model, entry):
    label = entry.get("result")
    path = "/api/videos/" + item["id"]
    body = {"vocalScores": {model: entry}}
    if label:
        body["vocal"] = label
        if "updatedAt" in item:
            body["expected"] = item["updatedAt"]
    status, response = atlas.call("PATCH", path, body)
    if status == 409 and response.get("code") == "STALE":
        # 重判已有分数时等下轮重读。首次打分只补分数，避免覆盖人工标注。
        if model in item.get("vocalScores", {}):
            return None
        score = score_entry(entry, entry["at"])
        check(*atlas.call("PATCH", path, {"vocalScores": {model: score}}), "保存人声分数")
        return None
    check(status, response, "保存人声分数")
    return label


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
    for candidate, entry, label in relabel:
        if stop.is_set():
            break
        try:
            saved = write_score(atlas, candidate, policy["model"], {**entry, "result": label})
        except (OSError, RuntimeError) as error:
            print(f"按分数重判 {candidate['bvid']} 失败：{error}", flush=True)
            break
        progress[saved or "undecided"] += 1
        progress["done"] += 1
        if saved:
            print(f"[{progress['done']}/{progress['total']}] {candidate['bvid']} P{candidate['page']} 按分数重判为 {saved}", flush=True)
        if progress["done"] % SAVE_EVERY == 0:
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
                entry = score_entry(result, now().isoformat(), label)
                saved = write_score(atlas, item, policy["model"], entry)
                state.pop(item["id"], None)
                progress[saved or "undecided"] += 1
                note = saved or ("资源已更新，只保存分数" if label else "拿不准，留给人")
            except Rejected as error:  # 被 B 站拒绝：不算在这条资源头上
                progress["state"] = "paused"
                note = f"被 B 站拒绝（{error}），这一轮停下，下一轮再读"
            except Exception as error:  # 下载或推理失败：记下来，隔天再试
                seen = state.get(item["id"]) or {}
                attempts = seen.get("attempts", 0) + 1 if seen.get("model") == policy["model"] else 1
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
            if progress["done"] % SAVE_EVERY == 0 and progress["done"] < progress["total"]:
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


def release_memory():
    gc.collect()
    if sys.platform == "linux":
        import ctypes

        # glibc 能归还空闲堆页，其他 libc 不一定提供这个接口。
        trim = getattr(ctypes.CDLL(None), "malloc_trim", None)
        if trim is not None:
            trim(ctypes.c_size_t(0))


class ModelLoadError(Exception):
    """模型加载失败应退出，不能按站点连接失败反复重试。"""


def run(atlas, fetch, load_score, stop, poll_seconds=900, policy=POLICY, once=False):
    """常驻：心跳；每隔一段时间读一次待检测候选，有要检测的就做；连不上本站就过一会儿再试。"""
    last_beat = None
    progress = batch_progress()

    def beat(current=None, force=False):
        nonlocal last_beat, progress
        if current is not None:
            progress = current
        if force or last_beat is None or time.monotonic() - last_beat >= HEARTBEAT_SECONDS:
            body = {"version": VERSION, "capabilities": [], "vocal": {**progress, "model": policy["model"]}}
            check(*atlas.call("POST", "/api/workers/heartbeat", body), "心跳")
            last_beat = time.monotonic()

    while not stop.is_set():
        score = None
        retry = False
        try:
            beat()
            candidates = check(*atlas.call("GET", "/api/workers/vocal/candidates", timeout=120), "读人声候选")
            state = load_state(atlas)
            videos = candidates.get("videos", [])
            state = migrate_scores(atlas, videos, state, stop, beat)
            if stop.is_set():
                break
            todo = pick(videos, state, policy=policy)
            relabel = restate(videos, policy=policy)
            if todo or relabel:
                print(f"要检测 {len(todo)} 个资源，按分数重判 {len(relabel)} 个", flush=True)
                if todo:
                    try:
                        score = load_score()
                    except (OSError, RuntimeError) as error:
                        raise ModelLoadError(f"加载 {policy['model']} 失败：{error}") from error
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
            retry = True
        finally:
            if score is not None:
                # 绑定方法持有 Analyzer 和 ONNX 会话，在休眠或重试前释放。
                del score
                release_memory()
        if retry:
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
    options = {"threads": int(configured_threads)} if configured_threads else {}

    def load_score():
        return Analyzer(**options).analyze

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
        Atlas(url, key), fetch, load_score, stop,
        float(os.environ.get("VOCAL_POLL_SECONDS", "900")),
        policy=policy, once=once,
    )


if __name__ == "__main__":
    main()
