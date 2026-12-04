"""用 PANNs MobileNetV2（AudioSet 标注，ONNX 版，只输出第 27 类 Singing）给一段音频打分。

FFmpeg 把音频转成 32 kHz、左右声道平均的 float32，按 10 秒一个窗口（不重叠，最后一段补零）
送进模型，每个窗口得到一个 Singing 概率，再记下这段的 RMS。模型文件随仓库提供，
由 export_model.py 从官方权重转换，载入前核对 SHA-256。
"""
import hashlib
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from scoring import summarize

# 本站任务里的 policy.model 要和这个一致（阈值是按这个模型定的）
MODEL_NAME = "panns-mobilenetv2"
MODEL = Path(__file__).with_name("models") / "singing-mobilenetv2.onnx"
MODEL_SHA256 = "7791c31a8b6473927bd8c5665728128a7a04696f1f649a3b0c1d468d8cd7acc9"
BATCH = 8


def ffmpeg_path():
    configured = os.environ.get("FFMPEG")
    if configured:
        return configured
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        raise RuntimeError("找不到 FFmpeg：请安装 ffmpeg，或 pip install imageio-ffmpeg，或设置 FFMPEG")


class Analyzer:
    """常驻一个模型，逐首打分（模型约 20 MB，进程常驻内存约 150 MB）。"""

    def __init__(self, threads=2, model=MODEL):
        import onnxruntime

        with open(model, "rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != MODEL_SHA256:
                raise RuntimeError(f"模型文件校验失败：{model}")
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        self.session = onnxruntime.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])

    def analyze(self, path, policy):
        import numpy as np

        rate = policy["sampleRate"]
        size = rate * policy["windowSeconds"]
        command = [
            ffmpeg_path(), "-nostdin", "-v", "error", "-i", str(path), "-vn", "-af",
            f"aformat=sample_fmts=flt:sample_rates={rate}:channel_layouts=stereo,"
            "pan=mono|c0=0.5*c0+0.5*c1",
            "-f", "f32le", "pipe:1",
        ]
        windows, pending, position = [], [], 0

        def flush():
            batch = np.stack([np.pad(w, (0, size - len(w))) for w in pending]).astype("float32")
            for window, singing in zip(pending, self.session.run(None, {"audio": batch})[0]):
                energy = max(float(np.mean(window.astype("float64") ** 2)), 1e-12)
                windows.append({"length": len(window) / rate, "rmsDb": 10 * math.log10(energy), "singing": float(singing)})
            pending.clear()

        with tempfile.TemporaryFile() as errors:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors)
            try:
                while True:
                    raw = process.stdout.read(size * 4)
                    if not raw:
                        break
                    window = np.frombuffer(raw[: len(raw) // 4 * 4], dtype="<f4")
                    position += len(window)
                    pending.append(window)
                    if len(pending) == BATCH:
                        flush()
                if pending:
                    flush()
                if process.wait(timeout=60):
                    errors.seek(0)
                    raise RuntimeError("FFmpeg 解码失败：" + errors.read().decode("utf-8", "replace")[-500:])
            finally:
                process.stdout.close()
                if process.poll() is None:
                    process.kill()
                    process.wait()
        if not position:
            raise RuntimeError("音频为空")
        return summarize(windows, position / rate, policy)
