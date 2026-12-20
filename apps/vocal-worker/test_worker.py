"""离线测试：分数汇总、挑资源、检测流程（不需要模型、不连网）。运行：python -m unittest test_worker.py"""
import gzip
import io
import json
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import weakref
from datetime import timedelta
from pathlib import Path

from download import PLAYURL, Rejected, download_audio
from kim import ensure_model
from scoring import KIM_POLICY, POLICY, classify, summarize
from worker import MAX_ATTEMPTS, RETRY_AFTER, SAVE_EVERY, Atlas, ModelLoadError, migrate_scores, now, pick, process, restate, run, save_state

# 分数从阈值推出来，不在测试里写死
OFF = POLICY["offThreshold"] / 2
ON = POLICY["onThreshold"] + 0.1
GRAY = (POLICY["offThreshold"] + POLICY["onThreshold"]) / 2
OK_DURATION = (POLICY["minDuration"] + POLICY["maxDuration"]) / 2


class Summarize(unittest.TestCase):
    def test_静音的窗口不算_最后一段按实际长度计(self):
        windows = [
            {"length": 10, "rmsDb": -80, "singing": 0.9},  # 静音：不算
            {"length": 10, "rmsDb": -20, "singing": 0.4},
            {"length": 10, "rmsDb": -20, "singing": 0.01},
            {"length": 5, "rmsDb": -20, "singing": 0.2},  # 最后一段只有 5 秒
        ]
        result = summarize(windows, 35, POLICY)
        self.assertAlmostEqual(result["mean"], (0.4 + 0.01 + 0.2) / 3)
        self.assertAlmostEqual(result["coverage"], 15 / 25)
        self.assertEqual(result["durationSec"], 35)

    def test_全是静音时没有均值(self):
        result = summarize([{"length": 1, "rmsDb": -90, "singing": 0.5}], 1, POLICY)
        self.assertIsNone(result["mean"])


def video(id, vocal="unknown", **extra):
    return {"id": id, "bvid": "BV1" + id, "page": 1, "cid": 100, "vocal": vocal, "available": True, "durationSec": OK_DURATION, **extra}


def ago(delta):
    return (now() - delta).isoformat()


class Pick(unittest.TestCase):
    def test_只挑人声未判断_能看_时长正常的(self):
        videos = [
            video("a"),
            video("b", "on"),
            video("c", "off"),
            video("d", available=False),
            video("e", durationSec=POLICY["maxDuration"] + 1),
            video("f", durationSec=None),  # 时长未知：下下来再看
            video("g", page=3, cid=300),
        ]
        todo = pick(videos, {})
        self.assertEqual([item["id"] for item in todo], ["a", "f", "g"])
        self.assertEqual(todo[2], {"id": "g", "bvid": "BV1g", "cid": 300, "page": 3})

    def test_两个模型按资源分数接力_同一模型不重复下载(self):
        panns = {POLICY["model"]: {"mean": None, "at": now().isoformat()}}
        both = {**panns, KIM_POLICY["model"]: {"mean": 0.4, "at": now().isoformat()}}
        videos = [
            video("new"), video("partial", vocalScores=panns), video("both", vocalScores=both),
            video("other", vocalScores={"older": {"mean": ON}}), video("manual", "off", vocalScores=panns),
        ]
        self.assertEqual([entry["id"] for entry in pick(videos, {})], ["new", "other"])
        self.assertEqual([entry["id"] for entry in pick(videos, {}, policy=KIM_POLICY)], ["partial"])

    def test_失败的隔一段时间再试_试够次数就不试了(self):
        later = RETRY_AFTER + timedelta(minutes=1)
        state = {
            "fresh": {"result": "failed", "model": POLICY["model"], "at": ago(timedelta(0)), "attempts": 1},
            "due": {"result": "failed", "model": POLICY["model"], "at": ago(later), "attempts": MAX_ATTEMPTS - 1},
            "spent": {"result": "failed", "model": POLICY["model"], "at": ago(later), "attempts": MAX_ATTEMPTS},
        }
        todo = pick([video("fresh"), video("due"), video("spent")], state)
        self.assertEqual([item["id"] for item in todo], ["due"])

    def test_清理已删除和已有分数的失败记录(self):
        failure = {"result": "failed", "model": POLICY["model"], "at": now().isoformat(), "attempts": 1}
        state = {"gone": failure, "scored": failure, "fresh": failure}
        pick([video("scored", vocalScores={POLICY["model"]: {"mean": GRAY}}), video("fresh")], state)
        self.assertEqual(state, {"fresh": failure})

class Migration(unittest.TestCase):
    def test_先迁分数再清理_不覆盖新分数_留下失败记录(self):
        at = now().isoformat()
        model = POLICY["model"]
        previous = {"result": "undecided", "model": model, "at": at, "mean": GRAY, "coverage": None}
        failure = {"result": "failed", "model": model, "at": at, "attempts": 1}
        kim = {KIM_POLICY["model"]: {"mean": 0.42, "at": at}}
        atlas = FakeAtlas([
            video("a", "off", vocalScores=kim), video("b", vocalScores={model: {"mean": None, "at": at}}),
            video("failed"), video("reset"),
        ], {"a": previous, "b": previous, "failed": failure,
            "reset": {**previous, "result": "on", "mean": ON, "coverage": 0.5}})
        run(atlas, fetched, self.fail, threading.Event(), once=True)
        self.assertEqual(atlas.videos[0]["vocalScores"], {**kim, model: {"mean": GRAY, "at": at}})
        self.assertEqual(atlas.videos[1]["vocalScores"][model]["mean"], None)
        self.assertEqual(atlas.videos[3]["vocalScores"][model]["coverage"], 0.5)
        self.assertEqual(atlas.stored, {"failed": failure})
        self.assertEqual(atlas.labels(), [])

    def test_候选里没有的旧分数照常迁移(self):
        at = now().isoformat()
        model = POLICY["model"]
        previous = {"result": "on", "model": model, "at": at, "mean": ON, "coverage": 0.5}
        atlas = FakeAtlas([video("a", "off")], {"a": previous})
        migrate_scores(atlas, [], atlas.stored, threading.Event(), lambda: None)
        self.assertEqual(
            atlas.videos[0]["vocalScores"],
            {model: {"mean": ON, "at": at, "coverage": 0.5, "result": "on"}},
        )
        self.assertEqual(atlas.stored, {})

    def test_迁移失败时原存储仍可重试(self):
        entry = {"result": "undecided", "model": POLICY["model"], "at": now().isoformat(), "mean": GRAY}
        atlas = FakeAtlas([video("a")], {"a": entry})
        with patch.object(atlas, "call", return_value=(503, {"message": "维护中"})):
            with self.assertRaises(RuntimeError):
                migrate_scores(atlas, atlas.videos, atlas.stored, threading.Event(), lambda: None)
        self.assertEqual(atlas.stored, {"a": entry})

class Restate(unittest.TestCase):
    def run_once(self, entry):
        atlas = FakeAtlas([video("a", vocalScores={POLICY["model"]: entry})])
        fetched_ids = []

        def fetch(item):
            fetched_ids.append(item["id"])
            return fetched(item)

        run(atlas, fetch, self.fail, threading.Event(), once=True)
        self.assertEqual(fetched_ids, [])
        return atlas

    def test_分数能判定时写回人声_不重新下载(self):
        entry = {"at": now().isoformat(), "mean": ON, "coverage": 0.75}
        atlas = self.run_once(entry)
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "on"})])
        self.assertEqual(atlas.scores("a"), {**entry, "result": "on"})
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        last = beats[-1]
        self.assertEqual((last["state"], last["total"], last["done"], last["on"]), ("idle", 1, 1, 1))

    def test_分数还在中间的保持不动(self):
        self.assertEqual(self.run_once({"at": now().isoformat(), "mean": GRAY}).labels(), [])

    def test_人把已判定的改回未标注_不按分数重写(self):
        self.assertEqual(self.run_once({"at": now().isoformat(), "mean": OFF, "result": "on"}).labels(), [])

    def test_换了模型的拿不准不按旧分数重判(self):
        self.assertEqual(restate([video("a", vocalScores={"older": {"mean": ON}})]), [])


class Kim(unittest.TestCase):
    def test_按KIM_POLICY判On和Off(self):
        middle = (KIM_POLICY["offThreshold"] + KIM_POLICY["onThreshold"]) / 2
        self.assertEqual(classify(KIM_POLICY["offThreshold"], OK_DURATION, KIM_POLICY), "off")
        self.assertIsNone(classify(KIM_POLICY["offThreshold"] + 0.01, OK_DURATION, KIM_POLICY))
        self.assertIsNone(classify(middle, OK_DURATION, KIM_POLICY))
        self.assertEqual(classify(KIM_POLICY["onThreshold"], OK_DURATION, KIM_POLICY), "on")
        self.assertEqual(classify(0.99, OK_DURATION, KIM_POLICY), "on")

    def test_时长超出范围的不判(self):
        self.assertIsNone(classify(0.0, KIM_POLICY["maxDuration"] + 1, KIM_POLICY))

    def test_模型文件校验不过就拒绝运行(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "Kim_Vocal_2.onnx"
            path.write_bytes(b"not the model")
            with self.assertRaises(RuntimeError):
                ensure_model(path)

    def test_Kim写入自己的分数和判定_不改PANNs(self):
        low, high = KIM_POLICY["offThreshold"], KIM_POLICY["onThreshold"]
        for mean, expected in [(low, "off"), ((low + high) / 2, None), (high, "on")]:
            with self.subTest(mean=mean):
                panns = {"mean": GRAY, "at": now().isoformat()}
                atlas = FakeAtlas([video("a", vocalScores={POLICY["model"]: panns})])
                score = lambda path, policy: {"mean": mean, "durationSec": OK_DURATION, "coverage": 0.75}
                run(atlas, fetched, lambda: score, threading.Event(), policy=KIM_POLICY, once=True)
                models = {body["vocal"]["model"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"}
                self.assertEqual(models, {KIM_POLICY["model"]})
                self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": expected})] if expected else [])
                scores = atlas.videos[0]["vocalScores"]
                self.assertEqual(scores[POLICY["model"]], panns)
                result = scores[KIM_POLICY["model"]]
                self.assertEqual((result["mean"], result["coverage"], result.get("result")), (mean, 0.75, expected))
                self.assertEqual(atlas.stored, {})


class AtlasRequests(unittest.TestCase):
    def test_读候选请求gzip_压缩和原文都能解析(self):
        atlas = Atlas("https://atlas.example", "atk_test")
        candidates = {"videos": [{"id": "a", "bvid": "BV1a", "cid": 100}]}
        compressed = gzip.compress(json.dumps(candidates).encode())
        for reply in (Reply(candidates), Reply(compressed, {"Content-Encoding": "gzip"})):
            with patch("urllib.request.urlopen", return_value=reply) as send:
                self.assertEqual(atlas.call("GET", "/api/workers/vocal/candidates"), (200, candidates))
                self.assertEqual(send.call_args.args[0].get_header("Accept-encoding"), "gzip")

    def test_压缩的错误响应保留状态码和错误信息(self):
        atlas = Atlas("https://atlas.example", "atk_test")
        error = urllib.error.HTTPError(atlas.url, 503, "maintenance", {"Content-Encoding": "gzip"},
                                       io.BytesIO(gzip.compress(b'{"message":"maintenance"}')))
        with patch("urllib.request.urlopen", side_effect=error):
            self.assertEqual(atlas.call("GET", "/api/workers/vocal/candidates"), (503, {"message": "maintenance"}))

    def test_存状态时按gzip压缩(self):
        sent = {}

        def fake_urlopen(request, timeout=None):
            sent["encoded"] = request.get_header("Content-encoding")
            sent["body"] = request.data
            return Reply({})

        with patch("urllib.request.urlopen", fake_urlopen):
            save_state(Atlas("https://atlas.example", "atk_test"), {"a": {"result": "failed", "attempts": 1}})
        self.assertEqual(sent["encoded"], "gzip")
        self.assertEqual(json.loads(gzip.decompress(sent["body"])), {"value": {"a": {"result": "failed", "attempts": 1}}})


class FakeAtlas:
    def __init__(self, videos=(), state=None):
        self.videos, self.calls = list(videos), []
        self.stored = state

    def call(self, method, path, body=None, timeout=60, compress=False):
        self.calls.append((method, path, body, compress))
        if path == "/api/workers/vocal/candidates":
            return 200, {"videos": self.videos}
        if path == "/api/library":
            raise AssertionError("人声检测应读候选接口，不再拉整份曲库")
        if path == "/api/workers/storage/checks":
            if method == "PUT":
                self.stored = body["value"]
                return 200, {}
            return (404, {}) if self.stored is None else (200, {"value": self.stored})
        if path == "/api/changes":
            records = []
            for change in body["changes"]:
                record = self.apply(change["id"], change["data"])
                records.append(record)
            return 200, {"records": records}
        if method == "PATCH" and path.startswith("/api/videos/"):
            return 200, {"records": [self.apply(path.rsplit("/", 1)[1], body)]}
        return 200, {}

    def apply(self, key, body):
        record = next((v for v in self.videos if v["id"] == key), None)
        if record is None:
            record = video(key)
            self.videos.append(record)
        record.setdefault("vocalScores", {}).update(body["vocalScores"])
        if "vocal" in body:
            record["vocal"] = body["vocal"]
        return record

    def scores(self, key):
        return next(v for v in self.videos if v["id"] == key)["vocalScores"][POLICY["model"]]

    def labels(self):
        return [(path, {"vocal": body["vocal"]}) for method, path, body, _ in self.calls
                if method == "PATCH" and "vocal" in body]


def item(id):
    return {"id": id, "bvid": "BV1" + id, "cid": 100, "page": 1}


ITEMS = [item("a"), item("b")]


def fetched(entry):
    return (lambda: None), entry["id"]


class Process(unittest.TestCase):
    def test_有把握的交给本站_拿不准和失败的记下来_最后存一次(self):
        atlas = FakeAtlas()
        items = ITEMS + [item("c"), item("d")]
        means = {"a": ON, "b": GRAY}
        cleaned = []
        # c 上次失败过一次，这次又失败
        state = {"a": {"result": "failed", "model": POLICY["model"], "at": ago(RETRY_AFTER * 2), "attempts": 1},
                 "c": {"result": "failed", "model": POLICY["model"], "at": ago(RETRY_AFTER * 2), "attempts": 1}}

        def fetch(entry):
            if entry["id"] in "cd":
                raise RuntimeError("下载失败")
            return (lambda: cleaned.append(entry["id"])), entry["id"]

        process(atlas, items, state, fetch, lambda path, policy: {"mean": means[path], "durationSec": OK_DURATION}, threading.Event())
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "on"})])
        self.assertEqual(set(cleaned), {"a", "b"}, "下载的音频用完就删")
        self.assertEqual(atlas.scores("a")["mean"], ON)
        self.assertEqual(atlas.scores("b")["mean"], GRAY)
        self.assertEqual(set(atlas.stored), {"c", "d"})
        self.assertEqual((atlas.stored["c"]["result"], atlas.stored["c"]["attempts"]), ("failed", 2))
        self.assertEqual(atlas.stored["d"]["attempts"], 1)

    def test_时长不正常的就算分数很低也不自动判(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": OFF, "durationSec": POLICY["maxDuration"] + 60}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event())
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(atlas.scores("a")["mean"], OFF)

    def test_被B站拒绝就停下这一轮_被拒的不记失败_剩下的不再请求(self):
        earlier = {"result": "failed", "model": POLICY["model"], "at": ago(RETRY_AFTER * 2), "attempts": 1}
        for rejected_at, labelled in [("a", []), ("b", [("/api/videos/a", {"vocal": "on"})])]:
            atlas = FakeAtlas()
            # 被拒的这条上次失败过一次：这次不能变成第 2 次
            state = {rejected_at: dict(earlier)}
            requested = []

            def fetch(entry):
                requested.append(entry["id"])
                if entry["id"] == rejected_at:
                    raise Rejected("HTTP 412")
                return (lambda: None), entry["id"]

            items = [item("a"), item("b"), item("c"), item("d")]
            process(atlas, items, state, fetch, lambda path, policy: {"mean": ON, "durationSec": OK_DURATION}, threading.Event())
            self.assertEqual(requested[-1], rejected_at, "被拒之后一个请求都不再发")
            self.assertEqual(atlas.stored, {rejected_at: earlier})
            self.assertEqual(atlas.labels(), labelled)


class Reply(io.BytesIO):
    status = 200

    def __init__(self, body, headers=None):
        super().__init__(body if isinstance(body, bytes) else json.dumps(body).encode())
        self.headers = headers or {}


def upstream(playurl, files=None):
    """假的 B 站：播放地址接口回 playurl，音频地址回 files 里的内容（异常就抛出）；记下请求过的地址。"""
    calls = []

    def open_url(url):
        calls.append(url)
        answer = playurl if url.startswith(PLAYURL + "?") else (files or {})[url]
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, Reply) else Reply(answer)

    return open_url, calls


def http_error(code, headers=None):
    return urllib.error.HTTPError("https://bilibili", code, "error", headers or {}, io.BytesIO(b""))


def tracks(*audio):
    return {"code": 0, "data": {"dash": {"audio": list(audio)}}}


class Download(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)

    def download(self, open_url):
        return download_audio("BV1a", 100, self.directory.name, open_url=open_url)

    def test_按bvid和cid读接口_下载码率最高的音轨(self):
        open_url, calls = upstream(
            tracks(
                {"bandwidth": 67000, "baseUrl": "https://cdn/low"},
                {"bandwidth": 192000, "baseUrl": "https://cdn/high"},
                {"bandwidth": 132000, "baseUrl": "https://cdn/mid"},
            ),
            {"https://cdn/high": b"high audio"},
        )
        path = self.download(open_url)
        self.assertEqual(Path(path).read_bytes(), b"high audio")
        self.assertIn("bvid=BV1a", calls[0])
        self.assertIn("cid=100", calls[0])
        self.assertEqual(calls[1:], ["https://cdn/high"], "不读视频页，也不碰别的音轨")

    def test_主地址失败时用备用地址(self):
        open_url, calls = upstream(
            tracks({"bandwidth": 1, "baseUrl": "https://cdn/main", "backupUrl": ["https://cdn/backup"]}),
            {"https://cdn/main": urllib.error.URLError("连接被重置"), "https://cdn/backup": b"backup audio"},
        )
        self.assertEqual(Path(self.download(open_url)).read_bytes(), b"backup audio")
        self.assertEqual(calls[1:], ["https://cdn/main", "https://cdn/backup"])

    def test_没有音轨或地址都失败时算下载失败(self):
        for playurl, files in [
            ({"code": 0, "data": {"durl": [{"url": "https://cdn/video"}]}}, {}),
            ({"code": -404, "message": "啥都木有"}, {}),
            (tracks({"bandwidth": 1, "baseUrl": "https://cdn/main"}), {"https://cdn/main": urllib.error.URLError("超时")}),
        ]:
            open_url, _ = upstream(playurl, files)
            with self.assertRaises(RuntimeError):
                self.download(open_url)

    def test_和本站一样判定B站拒绝_主地址被拒不换备用地址(self):
        main = {"bandwidth": 1, "baseUrl": "https://cdn/main", "backupUrl": ["https://cdn/backup"]}
        voucher = {"x-bili-gaia-vvoucher": "challenge"}
        for playurl, files in [
            (http_error(412), {}),
            (http_error(429), {}),
            (http_error(403, voucher), {}),
            ({"code": -352}, {}),
            ({"code": -412}, {}),
            ({"code": -509}, {}),
            ({"code": 0, "data": {"v_voucher": "challenge"}}, {}),
            (Reply(tracks(main), voucher), {}),
            (tracks(main), {"https://cdn/main": http_error(412), "https://cdn/backup": b"audio"}),
        ]:
            open_url, calls = upstream(playurl, files)
            with self.assertRaises(Rejected):
                self.download(open_url)
            self.assertNotIn("https://cdn/backup", calls)

    def test_其他失败不算被拒(self):
        main = {"bandwidth": 1, "baseUrl": "https://cdn/main", "backupUrl": ["https://cdn/backup"]}
        for playurl, files in [
            (http_error(503), {}),
            ({"code": -400, "message": "请求错误"}, {}),
            # 音频 CDN 回 567：换备用地址，都不行就是普通的下载失败
            (tracks(main), {"https://cdn/main": http_error(567), "https://cdn/backup": http_error(567)}),
        ]:
            open_url, _ = upstream(playurl, files)
            with self.assertRaises(Exception) as caught:
                self.download(open_url)
            self.assertNotIsInstance(caught.exception, Rejected)


    def test_下载音频按分段请求整个文件_读播放地址不带(self):
        sent = {}

        def fake_urlopen(request, timeout=None):
            sent[request.full_url] = request.get_header("Range")
            if request.full_url.startswith(PLAYURL + "?"):
                return Reply(tracks({"bandwidth": 1, "baseUrl": "https://cdn/main"}))
            return Reply(b"audio")

        with patch("urllib.request.urlopen", fake_urlopen):
            self.assertEqual(Path(download_audio("BV1a", 100, self.directory.name)).read_bytes(), b"audio")
        playurl = next(url for url in sent if url.startswith(PLAYURL + "?"))
        self.assertIsNone(sent[playurl])
        self.assertEqual(sent["https://cdn/main"], "bytes=0-")

class Run(unittest.TestCase):
    def test_空闲不加载_一轮只加载一次_休眠前释放下轮重建(self):
        atlas = FakeAtlas()
        stop = threading.Event()
        models = []
        processed = []

        class Analyzer:
            def __init__(self):
                models.append(weakref.ref(self))

            def analyze(self, path, policy):
                processed.append(path)
                return {"mean": ON, "durationSec": OK_DURATION}

        def idle(seconds):
            clock.time.return_value += seconds
            self.assertTrue(all(ref() is None for ref in models))
            if not atlas.videos:
                self.assertEqual(models, [])
                atlas.videos.extend([video("a"), video("b")])
            elif len(atlas.videos) == 2:
                self.assertEqual(len(models), 1)
                atlas.videos.append(video("c"))
            else:
                stop.set()

        with patch("worker.time") as clock, patch.object(stop, "wait", idle):
            clock.time.return_value = 0
            clock.monotonic.return_value = 0
            run(atlas, fetched, lambda: Analyzer().analyze, stop, poll_seconds=1)
        self.assertEqual(processed, ["a", "b", "c"])
        self.assertEqual(len(models), 2)

    def test_批次中途写入失败_等待重试前释放模型(self):
        class BrokenAtlas(FakeAtlas):
            def call(self, method, path, *args, **kwargs):
                if method == "PUT":
                    return 503, {"message": "维护中"}
                return super().call(method, path, *args, **kwargs)

        atlas = BrokenAtlas([video("a")])
        stop = threading.Event()
        models = []

        def load():
            def score(path, policy):
                return {"mean": ON, "durationSec": OK_DURATION}
            models.append(weakref.ref(score))
            return score

        def retry(seconds):
            self.assertEqual(len(models), 1)
            self.assertIsNone(models[0]())
            stop.set()

        with patch.object(stop, "wait", retry):
            run(atlas, fetched, load, stop, once=True)
        self.assertEqual(len(models), 1)

    def test_模型加载错误直接报错_不当作连接失败重试(self):
        stop = threading.Event()

        def load():
            stop.set()
            raise RuntimeError("模型文件校验失败")

        with self.assertRaisesRegex(ModelLoadError, "模型文件校验失败"):
            run(FakeAtlas([video("a")]), fetched, load, stop, once=True)

    def test_上报批次开始_定时心跳_每满一批条数和批次结束(self):
        total = SAVE_EVERY + 1
        atlas = FakeAtlas([video(str(i)) for i in range(total)])
        stop = threading.Event()

        def score(path, policy):
            if path == "1":
                clock.monotonic.return_value += 60
            if path == "3":
                raise RuntimeError("推理失败")
            if path == str(SAVE_EVERY):
                stop.set()
            mean = {"1": OFF, "2": GRAY}.get(path, ON)
            return {"mean": mean, "durationSec": OK_DURATION}

        with patch("worker.time") as clock:
            clock.time.return_value = 0
            clock.monotonic.return_value = 100
            run(atlas, fetched, lambda: score, stop)
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        self.assertEqual([(p["state"], p["done"]) for p in beats], [
            ("idle", 0), ("running", 0), ("running", 2), ("running", SAVE_EVERY), ("idle", total),
        ])
        self.assertEqual({p["model"] for p in beats}, {POLICY["model"]})
        self.assertTrue(beats[1]["startedAt"])
        self.assertEqual(beats[1]["startedAt"], beats[-1]["startedAt"])
        self.assertEqual(beats[-1]["total"], total)
        self.assertEqual([beats[-1][key] for key in ("on", "off", "undecided", "failed")], [total - 3, 1, 1, 1])

    def test_受限暂停_被拒绝的分P不计入完成或失败(self):
        atlas = FakeAtlas([video("a"), video("b")])
        stop = threading.Event()

        def fetch(entry):
            if entry["id"] == "b":
                raise Rejected("HTTP 412")
            return fetched(entry)

        def score(path, policy):
            return {"mean": ON, "durationSec": OK_DURATION}

        with patch.object(stop, "wait", side_effect=lambda seconds: stop.set()):
            run(atlas, fetch, lambda: score, stop)
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        last = beats[-1]
        self.assertEqual((last["state"], last["done"], last["total"], last["failed"]), ("paused", 1, 2, 0))

    def test_先发心跳_收到停止时把已做的存下来(self):
        atlas = FakeAtlas([video("a"), video("b")])
        stop = threading.Event()

        def score(path, policy):
            stop.set()  # 做完第一个就收到停止信号
            return {"mean": GRAY, "durationSec": OK_DURATION}

        run(atlas, fetched, lambda: score, stop)
        self.assertEqual(atlas.calls[0][1], "/api/workers/heartbeat")
        self.assertEqual(atlas.calls[0][2]["capabilities"], [], "人声检测自己挑资源，心跳不声明领任务能力")
        self.assertEqual(atlas.scores("a")["mean"], GRAY)
        self.assertNotIn("vocalScores", atlas.videos[1])

    def test_once跑完一轮就退出(self):
        atlas = FakeAtlas([])
        stop = threading.Event()
        thread = threading.Thread(
            target=run, args=(atlas, fetched, lambda *args: None, stop), kwargs={"once": True}, daemon=True,
        )
        thread.start()
        thread.join(5)
        self.assertFalse(thread.is_alive(), "--once 应该跑完一轮就退出")
        self.assertEqual(
            [path for _, path, _, _ in atlas.calls if path == "/api/workers/vocal/candidates"],
            ["/api/workers/vocal/candidates"],
            "只读一次候选，不拉整库",
        )
        self.assertFalse(any(path == "/api/library" for _, path, _, _ in atlas.calls))


if __name__ == "__main__":
    unittest.main()
