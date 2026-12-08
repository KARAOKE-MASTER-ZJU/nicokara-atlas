"""打分参数、逐窗口汇总与判定（纯函数，不依赖模型，便于测试）。

RMS 高于 activeRmsDb 的窗口算有声；mean 是有声窗口 Singing 概率的均值，
coverage 是有声时长里 Singing ≥ singingThreshold 的占比（最后一个窗口按实际长度计，只记录参考）。
判定只看 mean。阈值 2026-12-05 用旧曲库标题写明 On / Off 的 499 首定（排除整活、打 call、和声、导唱版）：
Off ≤ 0.03、On ≥ 0.12 时没有判错，86% 自动判定；术曲 On 的分数约为真人歌的一半，多半拿不准，留给人。
换模型要重新定阈值并改 model，旧的「拿不准」会按新模型重查。
"""

POLICY = {
    "model": "panns-mobilenetv2",
    "sampleRate": 32000,
    "windowSeconds": 10,
    "activeRmsDb": -50,
    "singingThreshold": 0.1,
    "offThreshold": 0.03,
    "onThreshold": 0.12,
    # 时长不在这个范围（秒）的不自动判定
    "minDuration": 10,
    "maxDuration": 720,
}


def classify(mean, duration_sec=None, policy=POLICY):
    """on / off，拿不准（中间段、时长异常、没有有声窗口）返回 None。"""
    if duration_sec is not None and not policy["minDuration"] <= duration_sec <= policy["maxDuration"]:
        return None
    if mean is None:
        return None
    if mean <= policy["offThreshold"]:
        return "off"
    if mean >= policy["onThreshold"]:
        return "on"
    return None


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
