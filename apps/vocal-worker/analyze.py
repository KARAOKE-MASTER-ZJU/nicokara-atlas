"""用 PANNs（Cnn14_DecisionLevelMax，AudioSet 逐帧事件检测）给一段音频打 Singing 分数。

和旧版 try_panns.py --stream 一致：FFmpeg 把音频转成 32 kHz、左右声道平均的 float32，
按 10 秒一块送进模型（最后一块补零，只取有效帧），每 100 帧（1 秒）取 Singing 均值和 RMS。
"""
import hashlib
import math
import os
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

from scoring import summarize

# AudioSet 类别表第 27 类：/m/015lz1 "Singing"
SINGING = 27
CLASSES = 527
CHECKPOINT = "Cnn14_DecisionLevelMax_mAP=0.385.pth"
CHECKPOINT_URL = (
    "https://zenodo.org/records/3987831/files/"
    "Cnn14_DecisionLevelMax_mAP%3D0.385.pth?download=1"
)
CHECKPOINT_MD5 = "70539c43c18b6a289b3199c503a82c5a"
HOP = 320  # 32 kHz 下一帧 10 毫秒


def ffmpeg_path():
    configured = os.environ.get("FFMPEG")
    if configured:
        return configured
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        found = shutil.which("ffmpeg")
        if not found:
            raise RuntimeError("找不到 FFmpeg：请安装 ffmpeg 或 imageio-ffmpeg，或设置 FFMPEG")
        return found


def md5(path):
    with open(path, "rb") as handle:
        return hashlib.file_digest(handle, "md5").hexdigest()


def ensure_checkpoint(cache):
    """下载官方权重并校验 MD5；校验通过才放到最终位置。"""
    target = Path(cache) / CHECKPOINT
    if target.exists() and md5(target) == CHECKPOINT_MD5:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".part")
    print("下载 PANNs 模型权重（约 330 MB）…", flush=True)
    request = urllib.request.Request(CHECKPOINT_URL, headers={"User-Agent": "atlas-vocal-worker"})
    with urllib.request.urlopen(request, timeout=60) as response, open(partial, "wb") as out:
        shutil.copyfileobj(response, out, 1 << 20)
    if md5(partial) != CHECKPOINT_MD5:
        partial.unlink()
        raise RuntimeError("模型权重校验失败")
    partial.replace(target)
    return target


class Analyzer:
    """常驻一个模型，逐首打分。"""

    def __init__(self, cache, threads=2, device="cpu"):
        import torch
        from panns_inference.models import Cnn14_DecisionLevelMax

        torch.set_num_threads(threads)
        self.torch = torch
        self.device = device
        model = Cnn14_DecisionLevelMax(
            sample_rate=32000,
            window_size=1024,
            hop_size=HOP,
            mel_bins=64,
            fmin=50,
            fmax=14000,
            classes_num=CLASSES,
        )
        # 权重已按 MD5 校验过官方文件；文件里除了张量还有训练进度等，不能只按 weights_only 读
        state = torch.load(
            ensure_checkpoint(cache), map_location=device, weights_only=False
        )
        model.load_state_dict(state["model"])
        model.to(device).eval()
        self.model = model

    def analyze(self, path, policy):
        import numpy as np

        rate = policy["sampleRate"]
        block = rate * policy["chunkSeconds"]
        command = [
            ffmpeg_path(), "-nostdin", "-v", "error", "-i", str(path), "-vn", "-af",
            f"aformat=sample_fmts=flt:sample_rates={rate}:channel_layouts=stereo,"
            "pan=mono|c0=0.5*c0+0.5*c1",
            "-f", "f32le", "pipe:1",
        ]
        windows, position = [], 0
        with tempfile.TemporaryFile() as errors:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors)
            try:
                while True:
                    raw = process.stdout.read(block * 4)
                    if not raw:
                        break
                    audio = np.frombuffer(raw[: len(raw) // 4 * 4], dtype="<f4")
                    length = len(audio)
                    padded = np.pad(audio, (0, block - length)) if length < block else audio
                    with self.torch.no_grad():
                        tensor = self.torch.from_numpy(padded[None].copy()).to(self.device)
                        frames = self.model(tensor, None)["framewise_output"][0]
                    singing = frames[:, SINGING].cpu().numpy()
                    valid = min(len(singing), math.ceil(length / HOP))
                    for offset in range(0, valid, 100):
                        segment = audio[offset * HOP : (offset + 100) * HOP]
                        if not len(segment):
                            continue
                        energy = max(float(np.mean(segment.astype("float64") ** 2)), 1e-12)
                        windows.append({
                            "seconds": (position + offset * HOP) / rate,
                            "rmsDb": 10 * math.log10(energy),
                            "singing": float(singing[offset : offset + 100][: valid - offset].mean()),
                        })
                    position += length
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
