"""离线测试：分数汇总、挑资源、检测流程（不需要模型、不连网）。运行：python -m unittest test_worker.py"""
import threading
import unittest
from datetime import timedelta

from scoring import POLICY, summarize
from worker import MAX_ATTEMPTS, RETRY_AFTER, now, pick, process, run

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
    return {"id": id, "bvid": "BV1" + id, "page": 1, "vocal": vocal, "available": True, "durationSec": OK_DURATION, **extra}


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
            video("g", page=3),
        ]
        todo = pick(videos, {})
        self.assertEqual([item["id"] for item in todo], ["a", "f", "g"])
        self.assertEqual(todo[2]["url"], "https://www.bilibili.com/video/BV1g/?p=3")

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

    def test_人已经标了或资源没了的记录会清掉_存储不会越攒越多(self):
        state = {
            "marked": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0))},
            "gone": {"result": "failed", "model": POLICY["model"], "at": ago(timedelta(0)), "attempts": 1},
            "kept": {"result": "undecided", "model": POLICY["model"], "at": ago(timedelta(0))},
        }
        pick([video("marked", "on"), video("kept")], state)
        self.assertEqual(list(state), ["kept"])


class FakeAtlas:
    def __init__(self, videos=(), state=None):
        self.videos, self.calls = list(videos), []
        self.stored = state

    def call(self, method, path, body=None, timeout=60):
        self.calls.append((method, path, body))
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


ITEMS = [{"id": "a", "url": "https://b/a"}, {"id": "b", "url": "https://b/b"}]


def fetched(url):
    return (lambda: None), url


class Process(unittest.TestCase):
    def test_推理当前这个时已经在下载下一个(self):
        fetching = threading.Event()
        scoring = threading.Event()
        scored = set()

        def fetch(url):
            if url.endswith("b"):
                fetching.set()
                self.assertTrue(scoring.wait(5))
            return (lambda: None), url

        def score(path, policy):
            if path.endswith("a"):
                # 第二个的下载在打第一个的分时就开始了
                scoring.set()
                self.assertTrue(fetching.wait(5))
            scored.add(path)
            return {"mean": OFF, "durationSec": OK_DURATION}

        process(FakeAtlas(), ITEMS, {}, fetch, score, threading.Event())
        self.assertEqual(scored, {item["url"] for item in ITEMS})

    def test_有把握的交给本站_拿不准和失败的记下来_最后存一次(self):
        atlas = FakeAtlas()
        items = ITEMS + [{"id": "c", "url": "https://b/c"}, {"id": "d", "url": "https://b/d"}]
        means = {"a": ON, "b": GRAY}
        cleaned = []
        # c 上次失败过一次，这次又失败
        state = {"a": {"result": "failed", "model": POLICY["model"], "at": ago(RETRY_AFTER * 2), "attempts": 1},
                 "c": {"result": "failed", "model": POLICY["model"], "at": ago(RETRY_AFTER * 2), "attempts": 1}}

        def fetch(url):
            if url[-1] in "cd":
                raise RuntimeError("下载失败")
            return (lambda: cleaned.append(url)), url

        process(atlas, items, state, fetch, lambda path, policy: {"mean": means[path[-1]], "durationSec": OK_DURATION}, threading.Event())
        self.assertEqual(atlas.labels(), [("/api/videos/a", {"vocal": "on"})])
        self.assertEqual(set(cleaned), {"https://b/a", "https://b/b"}, "下载的音频用完就删")
        self.assertNotIn("a", atlas.stored, "交上去的不用再记")
        self.assertEqual(atlas.stored["b"]["result"], "undecided")
        self.assertEqual((atlas.stored["c"]["result"], atlas.stored["c"]["attempts"]), ("failed", 2))
        self.assertEqual(atlas.stored["d"]["attempts"], 1)

    def test_时长不正常的就算分数很低也不自动判(self):
        atlas = FakeAtlas()
        score = lambda path, policy: {"mean": OFF, "durationSec": POLICY["maxDuration"] + 60}
        process(atlas, ITEMS[:1], {}, fetched, score, threading.Event())
        self.assertEqual(atlas.labels(), [])
        self.assertEqual(atlas.stored["a"]["result"], "undecided")


class Run(unittest.TestCase):
    def test_先发心跳_收到停止时把已做的存下来(self):
        atlas = FakeAtlas([video("a"), video("b")])
        stop = threading.Event()

        def score(path, policy):
            stop.set()  # 做完第一个就收到停止信号
            return {"mean": GRAY, "durationSec": OK_DURATION}

        run(atlas, fetched, score, stop)
        self.assertEqual(atlas.calls[0][1], "/api/workers/heartbeat")
        self.assertEqual(atlas.calls[0][2]["capabilities"], [], "人声检测不领任务，心跳只用来显示在线")
        self.assertEqual(list(atlas.stored), ["a"], "第二个没做，下次重新挑")


if __name__ == "__main__":
    unittest.main()
