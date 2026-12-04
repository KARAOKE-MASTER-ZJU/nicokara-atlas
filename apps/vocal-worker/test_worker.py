"""离线测试：分数汇总与任务流程（不需要模型、不连网）。运行：python -m unittest test_worker.py"""
import threading
import unittest

from scoring import summarize
from worker import process, run, JobLost

POLICY = {"sampleRate": 32000, "chunkSeconds": 10, "activeRmsDb": -50, "secondSingingThreshold": 0.005}


class Summarize(unittest.TestCase):
    def test_静音的秒不算_尾秒按实际长度计(self):
        windows = [
            {"seconds": 0, "rmsDb": -80, "singing": 0.9},  # 静音：不算
            {"seconds": 1, "rmsDb": -20, "singing": 0.04},
            {"seconds": 2, "rmsDb": -20, "singing": 0.001},
            {"seconds": 3, "rmsDb": -20, "singing": 0.02},  # 尾秒只有 0.5 秒
        ]
        result = summarize(windows, 3.5, POLICY)
        self.assertAlmostEqual(result["mean"], (0.04 + 0.001 + 0.02) / 3)
        self.assertAlmostEqual(result["coverage"], 1.5 / 2.5)
        self.assertEqual(result["durationSec"], 3.5)

    def test_全是静音时没有均值(self):
        result = summarize([{"seconds": 0, "rmsDb": -90, "singing": 0.5}], 1, POLICY)
        self.assertIsNone(result["mean"])


class FakeAtlas:
    def __init__(self, jobs, lost_after=None):
        self.jobs, self.calls, self.lost_after = list(jobs), [], lost_after

    def call(self, method, path, body=None, timeout=60):
        self.calls.append((method, path, body))
        if path == "/api/workers/jobs/claim":
            return (200, self.jobs.pop(0)) if self.jobs else (204, None)
        if path == "/api/vocal/results" and self.lost_after is not None:
            if sum(1 for c in self.calls if c[1] == "/api/vocal/results") > self.lost_after:
                return 409, {"code": "JOB_LOST"}
        return 200, {}


JOB = {
    "id": "7",
    "label": "人声检测 2 个资源",
    "params": {
        "policy": POLICY,
        "videos": [{"id": "v_a", "url": "https://b/a"}, {"id": "v_b", "url": "https://b/b"}],
    },
}


class Process(unittest.TestCase):
    def test_推理当前这个时已经在下载下一个(self):
        atlas = FakeAtlas([])
        fetching = threading.Event()
        order = []

        def fetch(url):
            order.append("fetch " + url[-1])
            if url.endswith("b"):
                fetching.set()
            return (lambda: None), url

        def score(path, policy):
            if path.endswith("a"):
                # 第二个的下载在打第一个的分时就开始了
                self.assertTrue(fetching.wait(5))
            order.append("score " + path[-1])
            return {"mean": 0.0, "coverage": 0.0}

        process(atlas, JOB, fetch, score, threading.Event())
        self.assertEqual(order, ["fetch a", "fetch b", "score a", "score b"])

    def test_逐个交结果和进度_失败的交错误_最后报完成(self):
        atlas = FakeAtlas([])
        cleaned = []

        def fetch(url):
            if url.endswith("b"):
                raise RuntimeError("下载失败")
            return (lambda: cleaned.append(url)), url + ".m4a"

        def score(path, policy):
            return {"mean": 0.05, "coverage": 0.9, "durationSec": 200}

        process(atlas, JOB, fetch, score, threading.Event())
        self.assertEqual(cleaned, ["https://b/a"], "下载的音频用完就删")
        posts = [c[2] for c in atlas.calls if c[1] == "/api/vocal/results"]
        self.assertEqual(posts[0]["results"], [{"videoId": "v_a", "mean": 0.05, "coverage": 0.9, "durationSec": 200}])
        self.assertEqual(posts[1]["results"], [{"videoId": "v_b", "error": "下载失败"}])
        self.assertEqual(atlas.calls[-1][2], {"status": "done", "progress": {"done": 2, "total": 2}})

    def test_任务被收回就停下(self):
        atlas = FakeAtlas([], lost_after=1)
        with self.assertRaises(JobLost):
            process(atlas, JOB, lambda url: ((lambda: None), url), lambda p, policy: {"mean": 0.0}, threading.Event())
        self.assertFalse(any(c[2] and c[2].get("status") for c in atlas.calls))

    def test_常驻循环先发心跳再领任务(self):
        atlas = FakeAtlas([JOB])
        stop = threading.Event()

        def score(path, policy):
            stop.set()  # 做完第一个就收到停止信号
            return {"mean": 0.001, "coverage": 0}

        run(atlas, lambda url: ((lambda: None), url), score, stop)
        self.assertEqual(atlas.calls[0][1], "/api/workers/heartbeat")
        self.assertEqual(atlas.calls[0][2]["capabilities"], ["vocal"])
        self.assertEqual(
            atlas.calls[-1][2],
            {"status": "failed", "error": "工作程序已停止"},
            "没做完的报失败，任务回到本站，下次重新排",
        )


if __name__ == "__main__":
    unittest.main()
