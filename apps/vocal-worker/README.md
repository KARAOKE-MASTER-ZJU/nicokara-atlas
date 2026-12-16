# 人声检测工作程序

给曲库里人声还没判断（`vocal` 为 `unknown`）的资源判断是 On Vocal 还是 Off Vocal。这是挂在本站外面的模块：自己读曲库、挑资源、下载音频、打分、判定，只把有把握的设成 On / Off；它只挑还没判断的，人或标题已经定了的不动，拿不准的留给人。默认用 PANNs 判 On / Off；另有 Kim 本地模式（中段取样、只看人声频段，见下文）。设计见 [redesign.md「第四批」](../../docs/redesign.md)。

只主动连本站，不开端口，放在哪台机器都行；自己的状态存在本站给这个 Key 的存储里，换机器不丢。不依赖仓库里的其他代码。

## 模型

PANNs MobileNetV2（AudioSet 标注）的 ONNX 版，只输出 Singing 概率，随仓库放在 [`models/`](models/)（20 MB，出处与许可见那里的 README）。用 ONNX Runtime 跑，不需要 PyTorch：进程常驻内存约 150 MB，一首 3–5 分钟的歌推理不到 1 秒（CPU 2 线程）。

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
| `VOCAL_POLL_SECONDS`     | `900`   | 做完一轮后隔多久再读曲库                                      |
| `FFMPEG`                 | 自动找  | FFmpeg 路径                                                   |
| `VOCAL_MODEL`            | `panns` | `panns` 或 `kim`，见「Kim 本地模式」                          |

常驻运行用独立发布包与 systemd 服务，安装步骤见 [人声检测部署说明](../../ops/workers/README.md#人声检测)。

**要放在国内的机器上（或者走回国代理）。** B 站音频 CDN 拒绝境外 IP（HTTP 567）。

## 流程

1. 每 60 秒心跳一次（只用来在导入页显示在不在线，人声检测不领任务）。
2. 读公开曲库（`GET /api/library`，待入库和已排除的不在里面，通过后下一轮才会查），读自己的状态（`GET /api/workers/storage/checks`），挑 `vocal` 为 `unknown`、可用、时长 10 秒到 12 分钟（未知的先下下来看）的资源；同一模型下判定过的都不重新下载：判出 `on` / `off` 的不再看，拿不准的每轮先按当前阈值用存下来的分数重判一次（判得出就直接改人声，不下载）；失败没到 24 小时的、失败满 3 次的跳过；只有资源不在曲库里了才把记录清掉（曲库删了、分 P 没了这些不会再读到）。
3. 逐个下载音轨：按资源的 `bvid` 和 `cid` 匿名读 B 站播放地址接口（`/x/player/playurl`，不读视频页），取 `dash.audio` 里码率最高的那条，主地址失败时用备用地址，没有音轨算下载失败（推理这一个时已在下载下一个，下载同一时间只有一个）→ FFmpeg 转 32 kHz、左右声道平均 → 10 秒一个窗口送进模型 → 有声窗口 Singing 概率的均值按 `POLICY` 判定。
4. On / Off 用本站统一的写入接口 `PATCH /api/videos/<资源 id> {vocal}` 设好（Key 的「人声检测」权限只允许改这个字段）；拿不准的记 `undecided`，下载或推理失败的记 `failed`（次数 +1）。按分数重判出来的不算检测，不下载也不记失败，只算进这一轮的进度。B 站拒绝时（HTTP 412/429，`code` 为 -352/-412/-509，或要求验证）这一轮停下：剩下的不再请求，被拒的这条不记失败，等下一轮再读。每 10 个、以及一轮结束时把状态写回 `PUT /api/workers/storage/checks`（请求体 gzip 压缩，`Content-Encoding: gzip`）。
5. 一轮做完等 `VOCAL_POLL_SECONDS` 再读曲库；连不上本站 30 秒后重试。收到停止信号（Ctrl+C / SIGTERM）时做完手上这一个、存好状态就停。

状态形如 `{"<资源 id>": {"result": "on" | "off" | "undecided" | "failed", "model": "panns-mobilenetv2", "at": "…", "mean": 0.07}}`（失败的另有 `attempts` 和 `error`）。交上去的也记着分数；每轮挑资源前会按当前阈值用存下来的 `mean` 把拿不准的重新归类，不用重新下载。单份存储上限 8 MB，按每条大约 150 字节算能记四五万条。想让它全部重查就删掉这份存储（`DELETE /api/workers/storage/checks`）。

## Kim 本地模式

`VOCAL_MODEL=kim` 换成 Kim Vocal 2（UVR 的 MDX-Net 人声分离模型）。它和 PANNs 是两种完全不同的打分方式：解码成 44.1 kHz 立体声，在歌曲中间 60% 里均匀取 3 段、每段约 6 秒（一共约 18 秒），一次送进模型；只算 120 Hz–6 kHz 的人声频段，`mean = √(人声能量 / 混音能量)`，`coverage` 是逐帧比值 ≥ 0.40 的占比（只记录，不参与判定）。只算这 18 秒，比整首逐窗口打分快得多：Mac 上实测每首约 7 秒（8 线程），原来的整首方式要 50–88 秒。

阈值 2026-12-16 在 PANNs 判不出的 347 条样本上定（On 56、Off 291），另用 BV1zK4y147Xq 合集的 40 个分P 做 On 这一侧的验证：

- ≤ 0.30 标 Off：291 条 Off 标中 248 条，没有把 On 标成 Off；
- ≥ 0.55 标 On：56 条 On 标中 49 条；8 条 Off 被标成 On，多半是保留和声的伴奏，当作可接受的干扰项；
- 中间留给人。合集 40 个分P（标题都写明 On）有 36 个标成 On。

阈值是在同一批样本上定的，有过拟合的风险；那个合集不在样本里，可以算一个独立验证。

用另开的 API Key 跑，存储按 Key 分开，和常驻的 PANNs 互不影响；`--once` 只跑一轮：

```sh
ATLAS_URL=https://… ATLAS_API_KEY=atk_… VOCAL_MODEL=kim .venv/bin/python worker.py --once
```

模型第一次运行时下载到 `~/.cache/atlas-vocal/Kim_Vocal_2.onnx`（约 64 MB），先核对 SHA-256 再使用；`KIM_MODEL` 指定已有文件，`KIM_MODEL_DIR` 换缓存目录。模型文件不进仓库。

打分方式和评估脚本 `gem_eval.py` 一致：44.1 kHz 立体声、7680 点汉宁窗、1024 跳步的 STFT，按 256 帧切片、每段只取中间 232 帧，人声能量乘 1.009 的增益后开根号。

来源与许可：模型文件来自 Ultimate Vocal Remover 的模型发布仓库 [`TRvlvr/model_repo`](https://github.com/TRvlvr/model_repo)（release `all_public_uvr_models`，66,759,214 字节，SHA-256 `ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b`）。UVR 的[第三方声明](https://github.com/Anjok07/ultimatevocalremovergui/blob/master/THIRD_PARTY_NOTICES.md)说明 UVR 本体是 MIT，但**模型不属于 UVR**、各归作者：这个发布仓库本身没有声明许可证（GitHub 上 license 为空），社区的 Hugging Face 镜像（如 `Politrees/UVR_resources`）把整个集合标为 MIT，并注明使用时要署名 UVR 及其开发者。工作程序只在本地下载使用，不随仓库分发这个文件。

## 维护

- `export_model.py`：从官方权重重新转出 `models/singing-mobilenetv2.onnx`（要另装 torch、torchlibrosa、onnx）。换了模型文件要同时改 `analyze.py` 的 `MODEL_SHA256`；换了模型要重新定 `scoring.py` 的阈值并改 `POLICY.model`（之前拿不准的会按新模型重查）。
- 测试：`python -m unittest test_worker.py`（分数汇总、挑资源与检测流程，不需要模型、不连网）。本站这边的判定与改标签见 `apps/server/test/workers/vocal.check.mjs`。
