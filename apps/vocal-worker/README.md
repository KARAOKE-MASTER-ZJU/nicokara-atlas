# 人声检测工作程序

给曲库里「未标注Vocal」的资源判断是 On Vocal 还是 Off Vocal。本站挑资源建任务，这个程序领走任务、下载音频、打分，把分数交回本站；On / Off 由本站按 [`packages/shared/src/rules/vocal.ts`](../../packages/shared/src/rules/vocal.ts) 判定，只替换「未标注Vocal」，人或标题已经定了的不动，拿不准的留给人。设计见 [redesign.md「人声检测」](../../docs/redesign.md)。

和[企划导入程序](../importer/)走同一套工作程序协议：只主动连本站，不开端口，放在哪台机器都行。不依赖仓库里的其他代码。

## 模型

PANNs MobileNetV2（AudioSet 标注）的 ONNX 版，只输出 Singing 概率，随仓库放在 [`models/`](models/)（20 MB，出处与许可见那里的 README）。用 ONNX Runtime 跑，不需要 PyTorch：进程常驻内存约 150 MB，一首 3–5 分钟的歌推理不到 1 秒（CPU 2 线程）。

为什么是它（2026-12-05，在国内机器上用旧曲库标题写明 On / Off 的资源比较）：同样 120 首，原来的 Cnn14 逐帧模型（312 MB，进程约 1 GB）零错判时能自动判定 90 首，MobileNetV2 是 108 首，Cnn10 109 首，MobileNetV1 93 首；MobileNetV2 与 Cnn10 区分能力相当，推理更快、文件更小。阈值随后用另外 400 首（排除整活、打 call、和声、导唱版）定，见 `vocal.ts`。合成人声（术曲、东方电子曲）的 Singing 分数只有真人歌的一半左右，多半落在灰区留给人；四个模型都是这样。

## 安装与运行

需要 Python 3.10+ 和 FFmpeg（系统的 `ffmpeg`；没有就 `pip install imageio-ffmpeg`）。

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

先在本站「导入」页「添加工作程序」，勾上「人声检测」，拿到 API Key。

```sh
ATLAS_URL=https://… ATLAS_API_KEY=atk_… .venv/bin/python worker.py
```

| 环境变量                 | 默认   | 说明                                          |
| ------------------------ | ------ | --------------------------------------------- |
| `VOCAL_THREADS`          | `2`    | 推理线程数                                    |
| `VOCAL_INTERVAL_SECONDS` | `2`    | 两次下载开始之间至少隔几秒                    |
| `BILIBILI_COOKIES`       | 无     | Netscape 格式的 Cookie 文件，B 站要求登录时用 |
| `FFMPEG`                 | 自动找 | FFmpeg 路径                                   |

常驻运行用 systemd 服务，安装步骤见 [ops/workers](../../ops/workers/README.md)。

**要放在国内的机器上（或者走回国代理）。** B 站音频 CDN 拒绝境外 IP（HTTP 567）。

## 流程

1. 每 60 秒心跳一次，报能做 `vocal`；长轮询领任务（最多等 25 秒）。
2. 本站在有在线的人声工作程序、且没有排队中的人声任务时，每 5 分钟挑最多 20 个资源建一个任务：带「未标注Vocal」、可用、没排除、时长 10 秒到 12 分钟、没检测过的（失败的隔 24 小时再试，最多 3 次）。
3. 任务里的 `policy.model` 和这里的模型不一致时直接报失败（阈值是按模型定的）。
4. 逐个下载音轨（yt-dlp，只要音频；推理这一个时已在下载下一个，下载同一时间只有一个）→ FFmpeg 转 32 kHz、左右声道平均 → 10 秒一个窗口送进模型 → 交回有声窗口 Singing 概率的均值 `mean`、演唱占比 `coverage` 和时长；下载或推理失败交回错误。每做完一个报一次进度，状态页能看到。
5. 收到停止信号（Ctrl+C / SIGTERM）时做完手上这一个就停，任务报失败，资源回到队列。

## 维护

- `export_model.py`：从官方权重重新转出 `models/singing-mobilenetv2.onnx`（要另装 torch、torchlibrosa、onnx）。换了模型文件要同时改 `analyze.py` 的 `MODEL_SHA256`；换了模型要重新定 `vocal.ts` 的阈值并改 `model`。
- 测试：`python -m unittest test_worker.py`（分数汇总与任务流程，不需要模型、不连网）。本站这边的判定与改标签见 `apps/server/test/workers/vocal.check.mjs`。
