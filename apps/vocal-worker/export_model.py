"""（维护用，平时不用跑）从 PANNs 官方权重转出 models/singing-mobilenetv2.onnx。

需要另装 torch、torchlibrosa、onnx；模型定义取自 qiuqiangkong/audioset_tagging_cnn 的固定提交，
权重取自 Zenodo 3987831（CC BY 4.0），都核对校验和。只保留输出里的第 27 类 Singing。
"""
import hashlib
import sys
import tempfile
import urllib.request
from pathlib import Path

COMMIT = "d2f4b8c18eab44737fcc0de1248ae21eb43f6aa4"
SOURCES = {
    "models.py": "7f9af440395ace5160bbb51d654a0dc35fb887fbf5edecb12da61ff6efb306d9",
    "pytorch_utils.py": "1464fcfbfc0fe4c55f690f6b39e1c80eeed5de1e7fd1b7fd30334d304de7dbe9",
}
WEIGHTS = "https://zenodo.org/records/3987831/files/MobileNetV2_mAP%3D0.383.pth?download=1"
WEIGHTS_MD5 = "838421a9262cce976aa247946d6e2983"


def fetch(url, digest, algorithm, path):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "atlas-vocal-worker"}), timeout=120) as r:
        data = r.read()
    if hashlib.new(algorithm, data).hexdigest() != digest:
        sys.exit(f"校验失败：{url}")
    path.write_bytes(data)


def main():
    import torch

    work = Path(tempfile.mkdtemp())
    for name, digest in SOURCES.items():
        fetch(f"https://raw.githubusercontent.com/qiuqiangkong/audioset_tagging_cnn/{COMMIT}/pytorch/{name}", digest, "sha256", work / name)
    fetch(WEIGHTS, WEIGHTS_MD5, "md5", work / "weights.pth")
    sys.path.insert(0, str(work))
    import models

    net = models.MobileNetV2(sample_rate=32000, window_size=1024, hop_size=320, mel_bins=64, fmin=50, fmax=14000, classes_num=527)
    net.load_state_dict(torch.load(work / "weights.pth", map_location="cpu", weights_only=False)["model"])
    net.eval()

    class Singing(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, audio):
            return self.inner(audio, None)["clipwise_output"][:, 27]

    target = Path(__file__).with_name("models") / "singing-mobilenetv2.onnx"
    torch.onnx.export(
        Singing(net).eval(), (torch.zeros(2, 320000),), str(target), input_names=["audio"], output_names=["singing"],
        dynamic_axes={"audio": {0: "batch"}, "singing": {0: "batch"}}, opset_version=17, dynamo=False,
    )
    print(target, hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
