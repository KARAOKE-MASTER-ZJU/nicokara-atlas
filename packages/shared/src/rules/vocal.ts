// 人声检测的判定规则，服务端与工作程序共用一份参数（工作程序在 apps/vocal-worker）。
// 模型：PANNs MobileNetV2（AudioSet，ONNX 版），32 kHz、左右声道平均、10 秒一个窗口（不重叠），
// 每个窗口得到 Singing 概率；RMS 高于 -50 dBFS 的窗口算有声，取有声窗口的均值（mean）判定。
// 阈值 2026-12-05 用旧曲库里标题写明 On / Off 的 499 首定（排除整活、打 call、和声、导唱版）：
// Off ≤ 0.03、On ≥ 0.12 时没有判错，86% 自动判定，其余留给人（多是带和声的 Off、合成人声的 On）。
// 术曲（合成人声）的 On 分数约为真人歌的一半，101 首术曲自动判定 68%、错 1 首；不单独处理，留在灰区
export const vocalPolicy = {
  model: "panns-mobilenetv2",
  sampleRate: 32000,
  windowSeconds: 10,
  activeRmsDb: -50,
  // 只用来算演唱占比（coverage），记录参考，不参与判定
  singingThreshold: 0.1,
  offThreshold: 0.03,
  onThreshold: 0.12,
  // 时长不在这个范围（秒）的不自动判定
  minDuration: 10,
  maxDuration: 720,
} as const;

export type VocalLabel = "on" | "off" | "review";

/**
 * 按有声窗口 Singing 概率的均值判定 On / Off；拿不准（中间段、时长异常、分数缺失）返回 review
 * @param mean 有声窗口 Singing 概率均值
 * @param durationSec 音频时长；为空时不检查
 */
export function classifyVocal(
  mean: unknown,
  durationSec?: number | null,
): VocalLabel {
  const p = vocalPolicy;
  if (
    typeof durationSec === "number" &&
    (durationSec < p.minDuration || durationSec > p.maxDuration)
  )
    return "review";
  if (typeof mean !== "number" || !Number.isFinite(mean)) return "review";
  if (mean <= p.offThreshold) return "off";
  if (mean >= p.onThreshold) return "on";
  return "review";
}
