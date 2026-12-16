# 人声检测工作程序

给曲库里人声还没判断（`vocal` 为 `unknown`）的资源判断是 On Vocal 还是 Off Vocal。这是挂在本站外面的模块：自己读曲库、挑资源、下载音频、打分、判定，只把有把握的设成 On / Off；它只挑还没判断的，人或标题已经定了的不动，拿不准的留给人。设计见 [redesign.md「第四批」](../../docs/redesign.md)。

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

| 环境变量                 | 默认   | 说明                       |
| ------------------------ | ------ | -------------------------- |
| `VOCAL_THREADS`          | `2`    | 推理线程数                 |
| `VOCAL_INTERVAL_SECONDS` | `2`    | 两次下载开始之间至少隔几秒 |
| `VOCAL_POLL_SECONDS`     | `900`  | 做完一轮后隔多久再读曲库   |
| `FFMPEG`                 | 自动找 | FFmpeg 路径                |

常驻运行用独立发布包与 systemd 服务，安装步骤见 [人声检测部署说明](../../ops/workers/README.md#人声检测)。

**要放在国内的机器上（或者走回国代理）。** B 站音频 CDN 拒绝境外 IP（HTTP 567）。

## 流程

1. 每 60 秒心跳一次（只用来在导入页显示在不在线，人声检测不领任务）。
2. 读公开曲库（`GET /api/library`，待入库和已排除的不在里面，通过后下一轮才会查），读自己的状态（`GET /api/workers/storage/checks`），挑 `vocal` 为 `unknown`、可用、时长 10 秒到 12 分钟（未知的先下下来看）的资源；同一模型下判定过的都不重新下载：判出 `on` / `off` 的不再看，拿不准的每轮先按当前阈值用存下来的分数重判一次（判得出就直接改人声，不下载）；失败没到 24 小时的、失败满 3 次的跳过；只有资源不在曲库里了才把记录清掉（曲库删了、分 P 没了这些不会再读到）。
3. 逐个下载音轨：按资源的 `bvid` 和 `cid` 匿名读 B 站播放地址接口（`/x/player/playurl`，不读视频页），取 `dash.audio` 里码率最高的那条，主地址失败时用备用地址，没有音轨算下载失败（推理这一个时已在下载下一个，下载同一时间只有一个）→ FFmpeg 转 32 kHz、左右声道平均 → 10 秒一个窗口送进模型 → 有声窗口 Singing 概率的均值按 `POLICY` 判定。
4. On / Off 用本站统一的写入接口 `PATCH /api/videos/<资源 id> {vocal}` 设好（Key 的「人声检测」权限只允许改这个字段）；拿不准的记 `undecided`，下载或推理失败的记 `failed`（次数 +1）。按分数重判出来的不算检测，不下载也不记失败，只算进这一轮的进度。B 站拒绝时（HTTP 412/429，`code` 为 -352/-412/-509，或要求验证）这一轮停下：剩下的不再请求，被拒的这条不记失败，等下一轮再读。每 10 个、以及一轮结束时把状态写回 `PUT /api/workers/storage/checks`（请求体 gzip 压缩，`Content-Encoding: gzip`）。
5. 一轮做完等 `VOCAL_POLL_SECONDS` 再读曲库；连不上本站 30 秒后重试。收到停止信号（Ctrl+C / SIGTERM）时做完手上这一个、存好状态就停。

状态形如 `{"<资源 id>": {"result": "on" | "off" | "undecided" | "failed", "model": "panns-mobilenetv2", "at": "…", "mean": 0.07}}`（失败的另有 `attempts` 和 `error`）。交上去的也记着分数；每轮挑资源前会按当前阈值用存下来的 `mean` 把拿不准的重新归类，不用重新下载。单份存储上限 8 MB，按每条大约 150 字节算能记四五万条。想让它全部重查就删掉这份存储（`DELETE /api/workers/storage/checks`）。

## 维护

- `export_model.py`：从官方权重重新转出 `models/singing-mobilenetv2.onnx`（要另装 torch、torchlibrosa、onnx）。换了模型文件要同时改 `analyze.py` 的 `MODEL_SHA256`；换了模型要重新定 `scoring.py` 的阈值并改 `POLICY.model`（之前拿不准的会按新模型重查）。
- 测试：`python -m unittest test_worker.py`（分数汇总、挑资源与检测流程，不需要模型、不连网）。本站这边的判定与改标签见 `apps/server/test/workers/vocal.check.mjs`。
