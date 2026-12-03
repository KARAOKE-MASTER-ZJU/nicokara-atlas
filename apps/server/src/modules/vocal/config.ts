// 人声检测临时音频缓存与模型报告工作目录
export const work = process.env.VOCAL_WORK_DIR || "/var/lib/nicokara-vocal";
// 运行 yt-dlp 与 PANNs 推理脚本所使用的 Python 解释器路径
export const python =
  process.env.VOCAL_PYTHON ||
  "/opt/nicokara-vocal-test-20261011/env/bin/python";
