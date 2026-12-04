# 人声检测工作程序

给曲库里「未标注Vocal」的资源判断是 On Vocal 还是 Off Vocal。本站挑资源建任务，这个程序领走任务、下载音频、用 PANNs 打分，把分数交回本站；On / Off 由本站按 [`packages/shared/src/rules/vocal.ts`](../../packages/shared/src/rules/vocal.ts) 判定，只替换「未标注Vocal」，人或标题已经定了的不动，拿不准的留给人。设计见 [redesign.md「人声检测」](../../docs/redesign.md)。

和[企划导入程序](../importer/)走同一套工作程序协议：只主动连本站，不开端口，放在哪台机器都行。不依赖仓库里的其他代码。

## 安装

需要 Python 3.10+ 和 FFmpeg（系统的 `ffmpeg`，或 `imageio-ffmpeg` 自带的）。

```sh
python3 -m venv .venv
.venv/bin/pip install torch --index-url https://download.pytorch.org/whl/cpu
.venv/bin/pip install -r requirements.txt
```

第一次运行会从 Zenodo 下载官方权重 `Cnn14_DecisionLevelMax_mAP=0.385.pth`（约 330 MB）：分 8 段同时下，每段断了各自续传，拼好按 MD5 校验后放进缓存目录。模型常驻内存约 1 GB。

## 运行

先在本站「导入」页「添加工作程序」，勾上「人声检测」，拿到 API Key。

```sh
ATLAS_URL=https://… ATLAS_API_KEY=atk_… .venv/bin/python worker.py
```

| 环境变量                 | 默认       | 说明                                          |
| ------------------------ | ---------- | --------------------------------------------- |
| `VOCAL_CACHE`            | `./.cache` | 模型权重放在哪                                |
| `VOCAL_THREADS`          | `2`        | 推理线程数                                    |
| `VOCAL_DEVICE`           | `cpu`      | 装了 CUDA 版 PyTorch 时可设 `cuda`            |
| `VOCAL_INTERVAL_SECONDS` | `2`        | 两次下载之间至少隔几秒                        |
| `BILIBILI_COOKIES`       | 无         | Netscape 格式的 Cookie 文件，B 站要求登录时用 |
| `FFMPEG`                 | 自动找     | FFmpeg 路径                                   |

**要放在国内的机器上。** B 站音频 CDN 拒绝境外 IP（HTTP 567）。

## 流程

1. 每 60 秒心跳一次，报能做 `vocal`；长轮询领任务（最多等 25 秒）。
2. 本站在有在线的人声工作程序、且没有排队中的人声任务时，每 5 分钟挑最多 20 个资源建一个任务：带「未标注Vocal」、可用、没排除、时长 10 秒到 12 分钟、没检测过的（失败的隔 24 小时再试，最多 3 次）。
3. 逐个下载音轨（yt-dlp，只要音频；推理这一个时已在下载下一个，下载同一时间只有一个）→ FFmpeg 转 32 kHz、左右声道平均 → 10 秒一块送进模型 → 每秒取 Singing 分数与 RMS → 交回 `mean`（活跃秒 Singing 均值）、`coverage`（活跃时长里 Singing ≥ 0.005 的占比）和时长；下载或推理失败交回错误。每做完一个报一次进度，状态页能看到。
4. 收到停止信号（Ctrl+C / SIGTERM）时做完手上这一个就停，任务报失败，资源回到队列。

## 测试

`python -m unittest test_worker.py`：分数汇总与任务流程，不需要模型、不连网。本站这边的判定与改标签见 `apps/server/test/workers/vocal.check.mjs`。
