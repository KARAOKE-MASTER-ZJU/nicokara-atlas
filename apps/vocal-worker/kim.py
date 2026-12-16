"""用 Kim Vocal 2（UVR 的 MDX-Net 人声分离模型）给一段歌打分：中段取 3 段、只看人声频段。

算法和评估脚本 gem_eval.py 一致（2026-12-16 在 PANNs 判不出的 347 条样本上定阈值）：
44.1 kHz 立体声、7680 点汉宁窗、1024 跳步的 STFT；在 20%–80% 区间均匀取 3 段，每段 256 帧，
只算 120 Hz–6 kHz，只取每段中间 232 帧。mean 是人声能量 / 混音能量再开根号；coverage 是
逐帧比值 ≥ 0.40 的占比，只记录。模型不随仓库分发，第一次运行时下载到本地缓存并核对 SHA-256。
"""
import hashlib
import os
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

from analyze import ffmpeg_path

MODEL_URL = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx"
MODEL_SHA256 = "ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b"
MODEL_NAME = "Kim_Vocal_2.onnx"
# 评估与模型都按 44.1 kHz 立体声做，参数改动会让分数和评估对不上
F = 3072
T = 256
NFFT = 7680
HOP = 1024
RATE = 44100
TRIM = 12
GAIN = 1.009
# 只算人声频段：120 Hz–6 kHz
LO = int(round(120 * NFFT / RATE))
HI = int(round(6000 * NFFT / RATE)) + 1
# 几乎没声音的段跳过；逐帧比值达到这个数算「这一段有人在唱」
SILENT_RMS = 1e-3
COVERAGE_RATIO = 0.40


def model_path():
    configured = os.environ.get("KIM_MODEL")
    if configured:
        return Path(configured).expanduser()
    directory = os.environ.get("KIM_MODEL_DIR")
    base = Path(directory).expanduser() if directory else Path.home() / ".cache" / "atlas-vocal"
    return base / MODEL_NAME


def verify_model(path):
    """核对模型的 SHA-256；不对就拒绝运行。"""
    here = Path(path)
    with open(here, "rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    if digest != MODEL_SHA256:
        raise RuntimeError(f"Kim Vocal 2 模型校验失败：{here}（期望 {MODEL_SHA256}，实际 {digest}）")
    return here


def ensure_model(path=None):
    """有就核对，没有就下载到缓存；下载的文件先校验再改名，免得留下半个文件。"""
    here = Path(path) if path else model_path()
    if here.exists():
        return verify_model(here)
    here.parent.mkdir(parents=True, exist_ok=True)
    print(f"第一次运行，下载 Kim Vocal 2 模型（约 64 MB）到 {here}", flush=True)
    with tempfile.NamedTemporaryFile(dir=here.parent, suffix=".part", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            with urllib.request.urlopen(MODEL_URL, timeout=300) as response:
                shutil.copyfileobj(response, handle)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        verify_model(temporary)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    os.replace(temporary, here)
    return here


def decode(path, np):
    """FFmpeg 解码成 44.1 kHz 立体声 float32，形状 (2, 采样数)。"""
    command = [
        ffmpeg_path(), "-nostdin", "-v", "error", "-i", str(path), "-vn",
        "-ar", str(RATE), "-ac", "2", "-f", "f32le", "pipe:1",
    ]
    raw = subprocess.check_output(command)
    if not raw:
        raise RuntimeError("音频为空")
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2).T.copy()


def stft(audio, np, window):
    """按评估脚本的做法做 STFT：反射补齐、汉宁窗，返回 (频点, 帧, 4 通道) 的模型输入。"""
    padded = np.pad(audio, ((0, 0), (NFFT // 2, NFFT // 2)), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, NFFT, axis=-1)[:, ::HOP, :]
    spectrum = np.fft.rfft(frames * window, axis=-1)
    spectrum = spectrum[:, :, :F]
    # 每个频点 4 个通道：左右声道的实部与虚部；最低 3 个频点置零（和评估脚本一致）
    features = np.stack((spectrum.real, spectrum.imag), axis=1).reshape(4, -1, F).transpose(2, 1, 0).copy()
    features[:3] = 0
    return features


def cut_segments(audio, np):
    """在中间 60% 里均匀取 3 段，每段 (T-1)*HOP 个采样点；太短就取中间一段、不够补零；
    静音段跳过（和评估脚本一致）。"""
    length = (T - 1) * HOP
    n = audio.shape[1] // HOP
    lo, hi = int(0.2 * n), int(0.8 * n) - T
    starts = (
        [lo + int(i * (hi - lo) / 2) for i in range(3)]
        if hi > lo
        else [max(0, (n - T) // 2)]
    )
    picked = []
    for start in starts:
        segment = audio[:, start * HOP:start * HOP + length]
        if segment.shape[1] < length:
            segment = np.pad(segment, ((0, 0), (0, length - segment.shape[1])))
        if float(np.sqrt(np.mean(segment**2))) < SILENT_RMS:
            continue
        picked.append(segment)
    return picked


class Analyzer:
    """常驻一个 Kim Vocal 2（ONNX，约 64 MB），整首打分一次。"""

    def __init__(self, threads=None, model=None):
        import onnxruntime

        path = ensure_model(model)
        options = onnxruntime.SessionOptions()
        if threads:
            options.intra_op_num_threads = threads
        self.session = onnxruntime.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])

    def analyze(self, path, policy):
        import numpy as np

        audio = decode(path, np)
        duration = audio.shape[1] / RATE
        segments = cut_segments(audio, np)
        if not segments:
            return {"mean": None, "coverage": 0.0, "durationSec": duration}
        window = np.hanning(NFFT + 1)[:-1].astype("float32")
        stacked = np.stack([stft(segment, np, window) for segment in segments])
        # ONNX 输入是 (批, 4 通道, 频点, 帧)
        output = self.session.run(None, {"input": stacked.transpose(0, 3, 1, 2)})[0]
        middle = slice(TRIM, T - TRIM)
        # 输出是 (批, 4 通道, 频点, 帧)：先按频道和频点求和，留下逐帧能量
        vocal = np.square(output[:, :, LO:HI, middle].astype("float64") * GAIN).sum(axis=(1, 2))
        mixed = np.square(stacked[:, LO:HI, middle, :].astype("float64")).sum(axis=(1, 3))
        mean = float(np.sqrt(vocal.sum() / max(mixed.sum(), 1e-12)))
        ratio = np.sqrt(vocal / np.maximum(mixed, 1e-12))
        return {"mean": mean, "coverage": float(np.mean(ratio >= COVERAGE_RATIO)), "durationSec": duration}
