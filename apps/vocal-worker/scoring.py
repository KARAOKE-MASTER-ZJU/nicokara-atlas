"""把逐秒的 Singing 分数汇总成本站判定要的两个数（纯函数，不依赖模型，便于测试）。

规则沿用旧版 2026-10-11 的策略（git ae664f5 scripts/vocal-detect）：
RMS 高于 activeRmsDb 的秒算活跃；mean 是活跃秒 Singing 的均值；
coverage 是活跃时长里 Singing ≥ secondSingingThreshold 的占比，尾秒按实际长度计。
判定（On / Off / 拿不准）在本站做，见 packages/shared/src/rules/vocal.ts。
"""


def summarize(windows, total_seconds, policy):
    """windows: [{'seconds': 开始秒, 'rmsDb': 分贝, 'singing': 分数}]，按时间顺序。"""
    active = [w for w in windows if w["rmsDb"] > policy["activeRmsDb"]]
    if not active:
        return {"mean": None, "coverage": 0.0, "durationSec": total_seconds}

    def length(window):
        return max(0.0, min(1.0, total_seconds - window["seconds"]))

    active_time = sum(length(w) for w in active)
    singing_time = sum(
        length(w) for w in active if w["singing"] >= policy["secondSingingThreshold"]
    )
    return {
        "mean": sum(w["singing"] for w in active) / len(active),
        "coverage": singing_time / active_time if active_time else 0.0,
        "durationSec": total_seconds,
    }
