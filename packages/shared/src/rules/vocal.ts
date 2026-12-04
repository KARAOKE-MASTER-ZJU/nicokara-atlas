// 人声检测的判定规则（PANNs Cnn14 逐帧事件检测的 Singing 分数），服务端与工作程序共用一份参数。
// 沿用旧版 2026-10-11 确定的策略（scripts/vocal-detect/panns-policy.json，git ae664f5）：
// 32 kHz、左右声道平均、10 秒分块；RMS 高于 -50 dBFS 的秒算活跃，取活跃秒 Singing 均值（mean），
// 以及活跃秒里 Singing ≥ 0.005 的占比（coverage）
export const vocalPolicy = {
  sampleRate: 32000,
  chunkSeconds: 10,
  activeRmsDb: -50,
  secondSingingThreshold: 0.005,
  offThreshold: 0.004,
  onThreshold: 0.03,
  // 灰区：均值 ≥ 0.01 且占比严格大于 60% 时算 On，其余留给人
  reviewOnMeanThreshold: 0.01,
  reviewOnCoverageThreshold: 0.6,
  // 时长不在这个范围（秒）的不自动判定
  minDuration: 10,
  maxDuration: 720,
} as const;

export type VocalLabel = "on" | "off" | "review";

/**
 * 按均值与占比判定 On / Off；拿不准（灰区、时长异常、分数缺失）返回 review
 * @param mean 活跃秒 Singing 均值
 * @param coverage 活跃秒里 Singing 达到门槛的占比（0–1）
 * @param durationSec 音频时长；为空时不检查
 */
export function classifyVocal(
  mean: unknown,
  coverage: unknown,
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
  if (
    mean >= p.reviewOnMeanThreshold &&
    typeof coverage === "number" &&
    Number.isFinite(coverage) &&
    coverage > p.reviewOnCoverageThreshold
  )
    return "on";
  return "review";
}
