"""离线测试：分数汇总、挑资源、检测流程（不需要模型、不连网）。运行：python -m unittest test_worker.py"""
import gzip
import io
import json
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
from datetime import timedelta
from pathlib import Path

from download import PLAYURL, Rejected, download_audio
from kim import ensure_model
from scoring import KIM_POLICY, POLICY, classify, summarize
from worker import MAX_ATTEMPTS, RETRY_AFTER, Atlas, now, pick, process, restate, run, save_state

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

    def test_拿不准的不再查_换了模型才重查(self):
        state = {
            "a": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(days=99))},
            "b": {"result": "undecided", "model": "旧模型", "at": ago(timedelta(0))},
        }
        self.assertEqual([item["id"] for item in pick([video("a"), video("b")], state)], ["b"])

    def test_失败的隔一段时间再试_试够次数就不试了(self):
        later = RETRY_AFTER + timedelta(minutes=1)
        state = {
            "fresh": {"result": "failed", "model": POLICY["model"], "at": ago(timedelta(0)), "attempts": 1},
            "due": {"result": "failed", "model": POLICY["model"], "at": ago(later), "attempts": MAX_ATTEMPTS - 1},
            "spent": {"result": "failed", "model": POLICY["model"], "at": ago(later), "attempts": MAX_ATTEMPTS},
        }
        todo = pick([video("fresh"), video("due"), video("spent")], state)
        self.assertEqual([item["id"] for item in todo], ["due"])

    def test_分过类的和拿不准的都不再查_资源没了才清掉(self):
        state = {
            "marked": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0))},
            "gone": {"result": "failed", "model": POLICY["model"], "at": ago(timedelta(0)), "attempts": 1},
            "kept": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0))},
            "off": {"result": "off", "model": POLICY["model"], "at": ago(timedelta(0)), "mean": OFF},
            "on": {"result": "on", "model": "旧模型", "at": ago(timedelta(0)), "mean": ON},
        }
        # 人把它改回未标注（marked 是 on）、换了模型的都照样不再查；分数留着，方便以后按分数重新定阈值
        todo = pick([video("marked", "on"), video("kept"), video("off"), video("on")], state)
        self.assertEqual([item["id"] for item in todo], ["on"], "换了模型的才重查")
        self.assertEqual(set(state), {"marked", "kept", "off", "on"}, "只有不在曲库里的记录清掉")
        self.assertEqual(state["off"]["result"], "off", "分过类的分数留着")
        self.assertEqual(state["off"]["mean"], OFF)

    def test_判出结果以后分数留在状态里(self):
        state = {}
        process(FakeAtlas(), [item("a")], state, lambda it: (None, Path("a.mp3")), lambda *a: {"mean": ON, "durationSec": OK_DURATION},
                threading.Event())
        self.assertEqual(state["a"]["result"], "on")
        self.assertEqual(state["a"]["mean"], ON)
        self.assertEqual(state["a"]["model"], POLICY["model"])


class Restate(unittest.TestCase):
    def run_once(self, state, videos):
        atlas = FakeAtlas(videos, state=state)
        stop, fetched_ids = threading.Event(), []

        def fetch(entry):
            fetched_ids.append(entry["id"])
            return fetched(entry)

        def score(*args):
            raise AssertionError("按分数重判不该再下载或打分")

        with patch.object(stop, "wait", side_effect=lambda seconds: stop.set()):
            run(atlas, fetch, score, stop)
        return atlas, fetched_ids

    def test_拿不准的记录过了阈值就直接标上进行_没有下载(self):
        state = {"a": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0)), "mean": ON}}
        atlas, fetched_ids = self.run_once(state, [video("a")])
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "on"})])
        self.assertEqual(fetched_ids, [], "按分数重判不下载")
        self.assertEqual(atlas.stored["a"]["result"], "on")
        self.assertEqual(atlas.stored["a"]["mean"], ON, "分数留着")
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        last = beats[-1]
        self.assertEqual((last["state"], last["total"], last["done"], last["on"]), ("idle", 1, 1, 1), "重判的算进这一轮进度")

    def test_分数还在中间的保持不动(self):
        state = {"a": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0)), "mean": GRAY}}
        atlas, fetched_ids = self.run_once(state, [video("a")])
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(fetched_ids, [], "拿不准的也不重新下载")
        self.assertEqual(atlas.stored["a"]["result"], "undecided")
        self.assertEqual(atlas.stored["a"]["mean"], GRAY)

    def test_人把已判定的改回未标注_不按分数重写(self):
        # 记录是 on，但分数按现在的阈值会判 off：不碰，保持「人改回去就不再查」
        state = {"a": {"result": "on", "model": POLICY["model"], "at": ago(timedelta(0)), "mean": OFF}}
        atlas, fetched_ids = self.run_once(state, [video("a")])
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(fetched_ids, [])
        self.assertEqual(atlas.stored["a"]["result"], "on")

    def test_换了模型的拿不准不按旧分数重判(self):
        state = {"a": {"result": "undecided", "model": "旧模型", "at": ago(timedelta(0)), "mean": ON}}
        self.assertEqual([item["id"] for item in restate([video("a")], state)], [], "旧模型的分数不能用")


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

    def test_Kim模式在阈值内标Off(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": KIM_POLICY["offThreshold"] / 2, "durationSec": OK_DURATION, "coverage": 0.2}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event(), policy=KIM_POLICY)
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "off"})])
        self.assertEqual(atlas.stored["a"]["result"], "off")

    def test_Kim模式过On阈值标On(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": KIM_POLICY["onThreshold"], "durationSec": OK_DURATION, "coverage": 0.9}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event(), policy=KIM_POLICY)
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "on"})])
        self.assertEqual(atlas.stored["a"]["result"], "on")

    def test_分数在中间记拿不准(self):
        atlas = FakeAtlas()
        middle = (KIM_POLICY["offThreshold"] + KIM_POLICY["onThreshold"]) / 2
        score = lambda path, policy: {"mean": middle, "durationSec": OK_DURATION, "coverage": 0.5}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event(), policy=KIM_POLICY)
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(atlas.stored["a"]["result"], "undecided")

    def test_状态里存下mean和coverage(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": 0.42, "durationSec": OK_DURATION, "coverage": 0.75}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event(), policy=KIM_POLICY)
        self.assertEqual(atlas.stored["a"]["mean"], 0.42)
        self.assertEqual(atlas.stored["a"]["coverage"], 0.75)

    def test_Kim模式按自己的模型名记状态(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": KIM_POLICY["offThreshold"] / 2, "durationSec": OK_DURATION, "coverage": 0.2}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event(), policy=KIM_POLICY)
        self.assertEqual(atlas.stored["a"]["model"], KIM_POLICY["model"])


class Storage(unittest.TestCase):
    def test_存状态时按gzip压缩(self):
        sent = {}

        class Response:
            status = 200

            def read(self):
                return b"{}"

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def fake_urlopen(request, timeout=None):
            sent["encoded"] = request.get_header("Content-encoding")
            sent["body"] = request.data
            return Response()

        with patch("urllib.request.urlopen", fake_urlopen):
            save_state(Atlas("https://atlas.example", "atk_test"), {"a": {"result": "on", "mean": ON}})
        self.assertEqual(sent["encoded"], "gzip")
        self.assertEqual(json.loads(gzip.decompress(sent["body"])), {"value": {"a": {"result": "on", "mean": ON}}})


class FakeAtlas:
    def __init__(self, videos=(), state=None):
        self.videos, self.calls = list(videos), []
        self.stored = state

    def call(self, method, path, body=None, timeout=60, compress=False):
        self.calls.append((method, path, body, compress))
        if path == "/api/library":
            return 200, {"videos": self.videos}
        if path == "/api/workers/storage/checks":
            if method == "PUT":
                self.stored = body["value"]
                return 200, {}
            return (404, {}) if self.stored is None else (200, {"value": self.stored})
        if method == "PATCH" and path.startswith("/api/videos/"):
            return 200, {}
        return 200, {}

    def labels(self):
        return [(c[1], c[2]) for c in self.calls if c[0] == "PATCH" and c[1].startswith("/api/videos/")]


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
        self.assertEqual(atlas.stored["a"]["result"], "on", "交上去的也记着，以后按分数重新定阈值")
        self.assertEqual(atlas.stored["a"]["mean"], ON)
        self.assertEqual(atlas.stored["b"]["result"], "undecided")
        self.assertEqual((atlas.stored["c"]["result"], atlas.stored["c"]["attempts"]), ("failed", 2))
        self.assertEqual(atlas.stored["d"]["attempts"], 1)

    def test_时长不正常的就算分数很低也不自动判(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": OFF, "durationSec": POLICY["maxDuration"] + 60}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event())
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(atlas.stored["a"]["result"], "undecided")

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
            done = {path.rsplit("/", 1)[-1] for path, _ in labelled}
            self.assertEqual(set(atlas.stored), done | {rejected_at}, "被拒的不记失败，其余没做的也不记")
            self.assertEqual(atlas.stored[rejected_at], earlier)
            self.assertEqual([atlas.stored[key]["result"] for key in done], ["on"] * len(done), "交上去的记着分数")
            self.assertEqual(atlas.labels(), labelled)


class Reply(io.BytesIO):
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
            # 境外 IP 读音频 CDN 是 567：换备用地址，都不行就是普通的下载失败
            (tracks(main), {"https://cdn/main": http_error(567), "https://cdn/backup": http_error(567)}),
        ]:
            open_url, _ = upstream(playurl, files)
            with self.assertRaises(Exception) as caught:
                self.download(open_url)
            self.assertNotIsInstance(caught.exception, Rejected)


class Run(unittest.TestCase):
    def test_上报批次开始_定时心跳_每十条和批次结束(self):
        atlas = FakeAtlas([video(str(i)) for i in range(11)])
        stop = threading.Event()

        def score(path, policy):
            if path == "1":
                clock.monotonic.return_value += 60
            if path == "3":
                raise RuntimeError("推理失败")
            if path == "10":
                stop.set()
            mean = {"1": OFF, "2": GRAY}.get(path, ON)
            return {"mean": mean, "durationSec": OK_DURATION}

        with patch("worker.time") as clock:
            clock.time.return_value = 0
            clock.monotonic.return_value = 100
            run(atlas, fetched, score, stop)
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        self.assertEqual([(p["state"], p["done"]) for p in beats], [
            ("idle", 0), ("running", 0), ("running", 2), ("running", 10), ("idle", 11),
        ])
        self.assertTrue(beats[1]["startedAt"])
        self.assertEqual(beats[1]["startedAt"], beats[-1]["startedAt"])
        self.assertEqual(beats[-1]["total"], 11)
        self.assertEqual([beats[-1][key] for key in ("on", "off", "undecided", "failed")], [8, 1, 1, 1])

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
            run(atlas, fetch, score, stop)
        beats = [body["vocal"] for _, path, body, _ in atlas.calls if path == "/api/workers/heartbeat"]
        last = beats[-1]
        self.assertEqual((last["state"], last["done"], last["total"], last["failed"]), ("paused", 1, 2, 0))

    def test_先发心跳_收到停止时把已做的存下来(self):
        atlas = FakeAtlas([video("a"), video("b")])
        stop = threading.Event()

        def score(path, policy):
            stop.set()  # 做完第一个就收到停止信号
            return {"mean": GRAY, "durationSec": OK_DURATION}

        run(atlas, fetched, score, stop)
        self.assertEqual(atlas.calls[0][1], "/api/workers/heartbeat")
        self.assertEqual(atlas.calls[0][2]["capabilities"], [], "人声检测自己挑资源，心跳不声明领任务能力")
        self.assertEqual(list(atlas.stored), ["a"], "第二个没做，下次重新挑")

    def test_once跑完一轮就退出(self):
        atlas = FakeAtlas([])
        stop = threading.Event()
        thread = threading.Thread(
            target=run, args=(atlas, fetched, lambda *args: None, stop), kwargs={"once": True}, daemon=True,
        )
        thread.start()
        thread.join(5)
        self.assertFalse(thread.is_alive(), "--once 应该跑完一轮就退出")
        self.assertEqual([path for _, path, _, _ in atlas.calls if path == "/api/library"], ["/api/library"], "只读一次曲库")


if __name__ == "__main__":
    unittest.main()
