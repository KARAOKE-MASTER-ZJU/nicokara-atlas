# 人声检测工作程序

给曲库里人声还没判断（`vocal` 为 `unknown`）的资源判断是 On Vocal 还是 Off Vocal。这是挂在本站外面的模块：自己从候选接口读待检测资源、挑资源、下载音频、打分、判定，只把有把握的设成 On / Off；它只挑还没判断的，人或标题已经定了的不动，拿不准的留给人。默认用 PANNs 判 On / Off；另有 Kim 本地模式（中段取样、只看人声频段，见下文）。设计见 [redesign.md「第四批」](../../docs/redesign.md)。

程序主动连接本站，检测分数按模型保存在资源上。各个 Key 分别记录失败重试情况。

## 模型

PANNs MobileNetV2（AudioSet 标注）的 ONNX 版，只输出 Singing 概率，随仓库放在 [`models/`](models/)（20 MB，出处与许可见那里的 README）。用 ONNX Runtime 跑，不需要 PyTorch。PANNs 和 Kim 都只在有音频需要检测时加载模型，每批结束后释放。空闲或只用已有分数重新判定时不会加载模型。

为什么是它（2026-12-05，在国内机器上用旧曲库标题写明 On / Off 的资源比较）：同样 120 首，原来的 Cnn14 逐帧模型（312 MB，进程约 1 GB）零错判时能自动判定 90 首，MobileNetV2 是 108 首，Cnn10 109 首，MobileNetV1 93 首；MobileNetV2 与 Cnn10 区分能力相当，推理更快、文件更小。阈值 2026-12-16 按标题写明 On / Off 的 800 条资源重定：Off ≤ 0.01、On ≥ 0.10，见 [`scoring.py`](scoring.py) 的 `POLICY`。带和声的 Off 会被判成 On，当作可接受的干扰项。合成人声（术曲、东方电子曲）的 Singing 分数只有真人歌的一半左右，多半落在灰区留给人；四个模型都是这样。

## 安装与运行

需要 Python 3.11+ 和 FFmpeg（系统的 `ffmpeg`；没有就 `pip install imageio-ffmpeg`）。

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

先在本站「导入」页「添加工作程序」，勾上「人声检测」，拿到 API Key。

```sh
ATLAS_URL=https://… ATLAS_API_KEY=atk_… .venv/bin/python worker.py
```

| 环境变量                 | 默认    | 说明                                                          |
| ------------------------ | ------- | ------------------------------------------------------------- |
| `VOCAL_THREADS`          | 见说明  | 推理线程数；PANNs 默认 2，Kim 默认交给 onnxruntime 按机器核数 |
| `VOCAL_INTERVAL_SECONDS` | `2`     | 两次下载开始之间至少隔几秒                                    |
| `VOCAL_POLL_SECONDS`     | `900`   | 做完一轮后隔多久再读待检测资源                                |
| `FFMPEG`                 | 自动找  | FFmpeg 路径                                                   |
| `VOCAL_MODEL`            | `panns` | `panns` 或 `kim`，见「Kim 本地模式」                          |

常驻运行用独立发布包与 systemd 服务，安装步骤见 [人声检测部署说明](../../ops/workers/README.md#人声检测)。

境外机器连的是 B 站海外音频 CDN，只接受带 `Range` 的请求，下载时已经带上（2026-12-17 在香港机器上实测可用）。

## 升级与运行

先升级站点并确认迁移 `0009` 已执行，再用各程序原来的 Key 启动新版 worker。每个 Key 首次运行时会分批把 `checks` 里的旧分数写回对应资源。已有的同模型分数优先。全部写入成功后，Key 存储只保留失败重试记录。迁移中断时用同一个 Key 重试。

1. 从 `GET /api/workers/vocal/candidates` 读取待检测资源（公开、可用、人声为 `unknown` 的资源，带已有分数）。公开的 `GET /api/library` 不再返回 `vocalScores`，分数只在这里和 `GET /api/library?all=1` 中提供。已知时长须在 10 秒到 12 分钟之间。
2. PANNs 挑还没有 `panns-mobilenetv2` 分数的资源。Kim 挑已有 PANNs 分数、还没有 `kim-vocal-2` 分数的资源。PANNs 的 `mean` 为 `null` 也算检测过。
3. 每次打分后，通过 `PATCH /api/videos/<资源 id>` 写入自己的 `vocalScores` 项，包含 `mean`、`at` 和可选的 `coverage`。有明确结论时同时写入 `vocal`，在该模型项的 `result` 中记录 `on` 或 `off`。改人声时保留各模型的分数。
4. 调整阈值后再运行相应模型，程序会按保存的分数重新判断先前拿不准的资源，省去下载和推理。已有 `result` 的记录会跳过重判，避免覆盖人工改回的未标注状态。
5. 失败后隔 24 小时再试，最多尝试 3 次。用原 Key 读取 `GET /api/workers/storage/checks` 可查看失败次数和原因。B 站拒绝请求时暂停本轮，被拒的资源留到下一轮处理。

常驻模式每轮结束后等待 `VOCAL_POLL_SECONDS`，连接本站失败后 30 秒重试。可在状态页查看检测进度。按 Ctrl+C 或发送 SIGTERM 会在当前资源处理完后停止。

## Kim 本地模式

`VOCAL_MODEL=kim` 换成 Kim Vocal 2（UVR 的 MDX-Net 人声分离模型）。它和 PANNs 是两种完全不同的打分方式：解码成 44.1 kHz 立体声，在歌曲中间 60% 里均匀取 3 段、每段约 6 秒（一共约 18 秒），一次送进模型；只算 120 Hz–6 kHz 的人声频段，`mean = √(人声能量 / 混音能量)`，`coverage` 是逐帧比值 ≥ 0.40 的占比（只记录，不参与判定）。只算这 18 秒，比整首逐窗口打分快得多：Mac 上实测每首约 7 秒（8 线程），原来的整首方式要 50–88 秒。

阈值 2026-12-16 在 PANNs 判不出的 347 条样本上定（On 56、Off 291），另用 BV1zK4y147Xq 合集的 40 个分P 做 On 这一侧的验证：

- ≤ 0.30 标 Off：291 条 Off 标中 248 条，没有把 On 标成 Off；
- ≥ 0.55 标 On：56 条 On 标中 49 条；8 条 Off 被标成 On，多半是保留和声的伴奏，当作可接受的干扰项；
- 中间留给人。合集 40 个分P（标题都写明 On）有 36 个标成 On。

阈值是在同一批样本上定的，有过拟合的风险；那个合集不在样本里，可以算一个独立验证。

先让常驻的 PANNs 跑完一轮，再用另一个有「人声检测」权限的 Key 执行一次 Kim 检测。`--once` 表示完成一轮后退出。

```sh
ATLAS_URL=https://… ATLAS_API_KEY=atk_… VOCAL_MODEL=kim .venv/bin/python worker.py --once
```

首次需要 Kim 推理时，程序将模型下载到 `~/.cache/atlas-vocal/Kim_Vocal_2.onnx`（约 64 MB），先核对 SHA-256 再使用；`KIM_MODEL` 指定已有文件，`KIM_MODEL_DIR` 换缓存目录。模型文件不进仓库。

打分方式和评估脚本 `gem_eval.py` 一致：44.1 kHz 立体声、7680 点汉宁窗、1024 跳步的 STFT，按 256 帧切片、每段只取中间 232 帧，人声能量乘 1.009 的增益后开根号。

来源与许可：模型文件来自 Ultimate Vocal Remover 的模型发布仓库 [`TRvlvr/model_repo`](https://github.com/TRvlvr/model_repo)（release `all_public_uvr_models`，66,759,214 字节，SHA-256 `ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b`）。UVR 的[第三方声明](https://github.com/Anjok07/ultimatevocalremovergui/blob/master/THIRD_PARTY_NOTICES.md)说明 UVR 本体是 MIT，但**模型不属于 UVR**、各归作者：这个发布仓库本身没有声明许可证（GitHub 上 license 为空），社区的 Hugging Face 镜像（如 `Politrees/UVR_resources`）把整个集合标为 MIT，并注明使用时要署名 UVR 及其开发者。工作程序只在本地下载使用，不随仓库分发这个文件。

## 维护

- `export_model.py`：从官方权重重新转出 `models/singing-mobilenetv2.onnx`（要另装 torch、torchlibrosa、onnx）。换了模型文件要同时改 `analyze.py` 的 `MODEL_SHA256`；换了模型要重新定 `scoring.py` 的阈值并改 `POLICY.model`（之前拿不准的会按新模型重查）。
- 测试：`python -m unittest test_worker.py`（分数汇总、挑资源与检测流程，不需要模型、不连网）。站点的分数写入与权限检查见 `apps/server/test/workers/key-permissions.check.mjs`。
