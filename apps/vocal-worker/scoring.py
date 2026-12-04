"""把逐窗口的 Singing 概率汇总成本站判定要的两个数（纯函数，不依赖模型，便于测试）。

RMS 高于 activeRmsDb 的窗口算有声；mean 是有声窗口 Singing 概率的均值，
coverage 是有声时长里 Singing ≥ singingThreshold 的占比（最后一个窗口按实际长度计）。
判定（On / Off / 拿不准）在本站做，见 packages/shared/src/rules/vocal.ts。
"""


def summarize(windows, total_seconds, policy):
    """windows: [{'length': 秒数, 'rmsDb': 分贝, 'singing': 概率}]，按时间顺序。"""
    active = [w for w in windows if w["rmsDb"] > policy["activeRmsDb"]]
    if not active:
        return {"mean": None, "coverage": 0.0, "durationSec": total_seconds}
    active_time = sum(w["length"] for w in active)
    singing_time = sum(w["length"] for w in active if w["singing"] >= policy["singingThreshold"])
    return {
        "mean": sum(w["singing"] for w in active) / len(active),
        "coverage": singing_time / active_time if active_time else 0.0,
        "durationSec": total_seconds,
    }
