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
import time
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
CHECKPOINT_SIZE = 327428481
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


def fetch_range(url, first, last, path, attempts=8):
    """把 [first, last] 这段字节下到 path；断了从已下的位置接着下。"""
    want = last - first + 1
    for attempt in range(1, attempts + 1):
        have = path.stat().st_size if path.exists() else 0
        if have >= want:
            return
        request = urllib.request.Request(
            url,
            headers={"User-Agent": "atlas-vocal-worker", "Range": f"bytes={first + have}-{last}"},
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response, open(path, "ab") as out:
                shutil.copyfileobj(response, out, 1 << 20)
        except OSError as error:
            if attempt == attempts:
                raise
            print(f"下载中断（{first}-{last}，第 {attempt} 次）：{error}，接着下", flush=True)
            time.sleep(min(30, attempt * 3))
    if path.stat().st_size < want:
        raise RuntimeError("模型权重没有下完")


def ensure_checkpoint(cache, parts=8):
    """下载官方权重并校验 MD5：分成几段同时下（每段断了各自接着下），拼好校验通过才放到最终位置。"""
    from concurrent.futures import ThreadPoolExecutor

    target = Path(cache) / CHECKPOINT
    if target.exists() and md5(target) == CHECKPOINT_MD5:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"下载 PANNs 模型权重（约 330 MB，{parts} 段同时下）…", flush=True)
    step = -(-CHECKPOINT_SIZE // parts)
    pieces = [
        (i * step, min(CHECKPOINT_SIZE, (i + 1) * step) - 1, target.with_suffix(f".part{i}"))
        for i in range(parts)
    ]
    with ThreadPoolExecutor(parts) as pool:
        for future in [pool.submit(fetch_range, CHECKPOINT_URL, *piece) for piece in pieces]:
            future.result()
    joined = target.with_suffix(".part")
    with open(joined, "wb") as out:
        for _, _, path in pieces:
            with open(path, "rb") as piece:
                shutil.copyfileobj(piece, out, 1 << 20)
    for _, _, path in pieces:
        path.unlink()
    if md5(joined) != CHECKPOINT_MD5:
        joined.unlink()
        raise RuntimeError("模型权重校验失败")
    joined.replace(target)
    return target


def quiet_panns_config():
    """panns_inference 一 import 就读 ~/panns_data/class_labels_indices.csv，没有就用 wget 去下
    （没装 wget 的机器直接报错）。这里只用模型本身和第 27 类 Singing，不需要类别表，
    所以在 import 之前放一份同样字段的配置进去，不让它读文件、也不下载。"""
    import sys
    import types

    if "panns_inference.config" in sys.modules:
        return
    config = types.ModuleType("panns_inference.config")
    config.sample_rate = 32000
    config.classes_num = CLASSES
    config.labels = [f"class {i}" for i in range(CLASSES)]
    config.labels[SINGING] = "Singing"
    config.ids = [""] * CLASSES
    config.lb_to_ix = {label: i for i, label in enumerate(config.labels)}
    config.ix_to_lb = dict(enumerate(config.labels))
    config.id_to_ix = {}
    config.ix_to_id = dict(enumerate(config.ids))
    sys.modules["panns_inference.config"] = config


class Analyzer:
    """常驻一个模型，逐首打分。"""

    def __init__(self, cache, threads=2, device="cpu"):
        import torch

        quiet_panns_config()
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
