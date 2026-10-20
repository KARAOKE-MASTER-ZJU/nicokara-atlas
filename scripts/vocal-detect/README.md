# 本地人声检测

## 本机检测后上传（Windows 工具）

双击项目根目录的 `local-vocal.bat` 打开菜单。首次选 1 安装隔离的 Python 环境和官方 PANNs 模型（需要 Python 3.12，约数百 MB 下载）；之后选 2 本机检测，选 3 查看上传预览，选 4 输入网站用户名和密码后上传。选 5 可以登录后检测并上传。密码不回显，登录令牌仅在当前进程内存中，不保存到文件。GitHub 登录与网站登录相互独立。

工具从 `https://nicokara-atlas.com/api/library` 读取资源，下载与模型推理均在本机执行。上传的是 On/Off/待确认标签，音频不会上传。无需在网站服务器安装模型或部署新接口。普通网站账号即可使用；管理员邮箱登录可用 `-Admin`。

```powershell
# 首次安装（仅需一次）
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/setup-local.ps1
# 列出候选队列，不下载、不推理、不改网站
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action plan
# 先试一首（仅保存本机结果）
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action detect -Limit 1
# 预览本机结果中哪些可上传
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action preview
# 输入网站账号，上传本机已完成结果
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action upload
# 登录、检测全部候选，然后上传
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action run
# 重试失败、指定源站 Cookie
powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action detect -RetryErrors -Cookies C:\path\cookies.txt
```

默认使用独立下载与检测流水线：2 路后台下载、预取最多 8 首，模型同时处理已下载的音频。终端只打印每首的中文结果或错误，不输出逐秒进度。模型默认总 CPU 预算为进程可用逻辑 CPU 的一半、最多 12 线程，在这台电脑上默认单模型 12 线程。可用 `-Workers 2` 同时检测两首（每个独立常驻模型分配 6 线程），`-Downloads 2` 调整下载并发，`-Prefetch 8` 调整缓冲上限。模型并发还受可用内存限制，最多 4 个；每个模型预留 2 GiB 并在模型池之外保留 4 GiB，资源未知时保持单模型。总预取上限 32 首，下载并发上限 4。

例如 `powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action run -Downloads 2 -Prefetch 8 -Workers 1` 使用默认流水线。下载批次在后台刷新曲库，不阻塞已有音频的检测；已下载队列达到上限时暂停补充。更新工具后，已经运行的旧终端进程不会自动切换规则，需要停止后重新启动。

每首结果或失败信息带本次进度，例如 `[1/1001] 歌名 → On Vocal`。分母排除缓存跳过项并遵守 `-Limit`，分子按实际处理完成顺序递增（失败也计数）；下载前发现线上标签或 URL 已改变的跳过项会从分母扣除。断点恢复时从本次剩余任务重新计数。

`-Threads 4` 显式设置总推理线程预算，`-Threads 1 -Workers 1` 使用服务器单线程计算设置，`-Threads 0` 恢复自动；预算不超过进程 CPU 亲和性范围。线程和并发不改变模型、分块或阈值。分数距离判定门槛不超过 0.000001，或灰区演唱占比接近 60% 时，自动用 CPU 单线程重新计算并采用复核结果，以降低浮点误差跨过标签边界的可能。边界复核期间会短暂加载额外模型。

已自行安装兼容 CUDA PyTorch 时可指定 `-Device cuda`，工具不会自动更换显卡驱动。Python 命令入口是 `scripts/vocal-detect/local_upload.py`，另支持 `--ids 视频资源ID ...` 与 `--output 目录`。`plan`、`preview` 和 `upload` 只依赖 Python 标准库；检测依赖安装步骤。模型下载受代理影响停滞时，可用 `setup-local.ps1 -Direct` 仅对模型文件直连；模型下载带进度、超时和校验，校验通过后才替换旧文件。

下载器遇到 HTTP 412、`No video formats found` 或格式不可用时，会尝试 Bilibili 公开播放接口提供的音频，保留分 P 选择并校验音频域名；无法公开播放的资源仍记为失败。终端显示具体下载错误，完整日志保留。更新后停止旧进程，再执行 `powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/local.ps1 -Action run -RetryErrors` 可重试失败条目并继续处理剩余资源。 独立音频不可用时再请求同一分 P 的普通 MP4，以 FFmpeg 无损复制音轨后检测；只接受完整的单文件 MP4。MP4 无音轨或提取失败会记为失败并保留源文件，不会标为 Off。上传确认后的清理同时覆盖 MP4 和提取的音频。

结果在 `outputs/local-vocal/`：`queue.json` 为候选，`results.json` 保存每条结果及检测时标签，`audio/<哈希>/` 保存源音频及单条结果，`upload-preview.json` 保存预览，`upload-receipt.json` 保存最近一次成功上传回执和音频清理记录。`workers/<编号>/model.log` 与音频目录的 `download.log` 用于排错。默认 2 路下载要求保留至少 5 GiB 空闲空间。主线程统一保存汇总结果，多个模型不会同时改写 `results.json`。

On、Off 和“Vocal待确认”都在上传成功、服务器返回的 URL 和标签与本机结果一致后自动删除下载的音频文件。检测失败、上传失败、未上传、人工修改后跳过或仅做预览的条目保留音频，便于重新检测或上传。结果 JSON、源站信息和日志保留，不会随音频删除。若上传响应丢失，下次 `upload` 确认网站已有相同结果时也会清理对应音频。文件被占用等清理失败会提示并记入回执，不影响已保存的标签，可在下次上传时重试清理。单独 `detect` 不删除音频；检测失败使用 `-RetryErrors` 重跑。

处理所有没有 On、Off 或“Vocal待确认”标签的有效 Bilibili 资源：无任何 Vocal 标签的资源和带“未标注Vocal”的资源都进入队列，包含待审核条目，保留分 P 与原有审核、上传者等标签。无需先补上“未标注Vocal”。按预取批次重新读取线上 URL 和标签，上传前再核对最新状态；当前标签与旧缓存的检测基准不同会重新检测，避免删掉待确认后仍被旧缓存跳过。未标注资源不根据标题或说明中的和声、ハモリ、コーラス字样跳过模型，包括合集公共说明提及多种 Vocal 版本的情况。仅源站时长异常（10–720 秒范围外）或解码不足 90% 时保留异常保护；模型灰区也进入“Vocal待确认”。失败不会当作 Off 上传。`unmarked-audio-v2` 缓存标识使旧说明触发结果重新检测；已经上传为待确认的条目可先移除“Vocal待确认”或改成“未标注Vocal”再重跑。

上传重新核对 URL、检测时完整标签集合和资源可用状态，已修改的条目跳过。提交使用网站现有 `PUT /api/library` 和 `expectedVersion`，版本冲突最多重读三次，不覆盖并发修改。曲库读取支持 gzip 响应，超过 1 MiB 的写入按网站现有协议 gzip 压缩。响应丢失后可以重新上传，相同标签结果会跳过。上传成功可在网站刷新查看标签；此工具不创建网站“后台 Vocal 任务”进度卡。

支持断点继续，相同网站、资源 ID、URL 和检测策略的已完成结果会复用。按 Ctrl+C 停止；或创建 `outputs/local-vocal/stop.request` 停止补充下载队列，并完成已下载/已在途的资源，恢复前删除它。`run` 模式遇到暂停标记后仍会上传已完成结果，如需先试听请使用 `detect`。崩溃遗留的 `run.lock` 仅在确认没有任务进程后删除。网站会话过期时已保存结果仍保留，重新执行 `upload` 登录即可。源站下载失败可提供自己的 Netscape Cookie 文件，详见对应 `download.log`。

验证：`python scripts/vocal-detect/test_local_upload.py`，覆盖真实本机 HTTP 传输、鉴权头、版本冲突重读、重复提交、人工修改保护、分 P 与判定边界，不写线上数据。

阈值一致性验证：`python scripts/vocal-detect/test_server_parity.py` 直接提取仓库中服务器 JavaScript 的判定函数，验证 10060 组分数判定与 360 组时长条件。两端共用 `try_panns.py`、同一官方 MD5 校验权重、32 kHz 左右声道平均、连续 10 秒分块、静音门槛 −50 dBFS 和 `panns-policy.json`。按用户最新要求，本机已取消服务器原有的标题/说明和声词预筛，正常时长的未标注资源实际运行模型；这是明确的流程差异，模型与分数阈值未变。

真实音频线程对照可运行 `.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/benchmark_cpu.py 音频路径`，默认每个线程配置连续处理同一整曲三次并比较中位耗时、Singing mean、演唱占比及标签。输出保存在 `outputs/local-vocal-cpu`，不下载、不上传、不改网站。

多首并行对照：`.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/benchmark_parallel.py 音频1 音频2 音频3 音频4`。三轮实测四首音频，预热后的两轮中位整组耗时为单模型 12 线程 12.42 秒、双模型各 6 线程 12.99 秒，分数和标签完全一致。三首对照同样没有加速（9.98 秒与 11.44 秒），因此默认以单模型配合独立下载流水线，双模型保持可选。报告保存在 `outputs/local-vocal-multisong*`；测试副本结束后删除，不写网站。

2026-10-21 本机 Ryzen 9 7940HX（16 核 / 32 线程、32 GB RAM）以同一 362.79 秒音频重复三次，中位处理耗时：1 线程 14.14 秒、2 线程 8.06 秒、4 线程 4.77 秒、8 线程 3.32 秒、12 线程 2.91 秒、16 线程 3.08 秒。各次 Singing mean、演唱占比与标签均和单线程完全一致，故本机默认采用 12 线程，约快 4.9 倍。耗时不含下载和首次模型加载；单首实测不代表所有音频均有相同加速比或逐位数值一致，因此保留边界单线程复核。

此检查证明模型阈值逻辑与仓库中的服务器实现一致，不能替代服务器部署文件、模型哈希及运行环境的现场核查。操作系统、FFmpeg/PyTorch 版本或 GPU/多线程可能带来微小浮点差异。网站可主动重标注既有标签；本机对未标注资源（含待审核）运行模型，并额外核对完整标签集合保护并发人工修改。

以下为历史实验脚本说明；新工具与旧 Demucs 队列使用不同输出目录。

读取线上 `/api/library`，按返回的 `videos` 数组顺序处理：必须带 `vocal-unmarked`，不能带 `pending-review`、`on` 或 `off`。每次下载前重新检查线上标签及 URL，保留分 P 参数。不会修改线上标签或数据库；这是本地计算工作流，无需在 ECS 安装模型。

## 启动与暂停

首次安装：`powershell -ExecutionPolicy Bypass -File scripts/vocal-detect/setup.ps1`

网站上的人声检测由 ECS 后台任务执行。本目录保留独立的本地实验工具，按以下命令启动和暂停；本地操作不会控制服务器上的检测任务。

每次只处理一条。也可用 `scripts/vocal-detect/start-background.ps1` 在本机后台运行，日志及进程信息保存在输出目录。电脑休眠/关机时无法继续计算。

在项目目录执行：

```powershell
# 处理全部尚未完成的记录
scripts/vocal-detect/run.ps1
# 仅刷新候选队列
scripts/vocal-detect/run.ps1 -Plan
# 处理下一条尚未完成的记录
scripts/vocal-detect/run.ps1 -Limit 1
# 重试失败记录，并继续未处理记录
scripts/vocal-detect/run.ps1 -RetryErrors
# 源站要求登录时，提供自己导出的 Netscape 格式 Cookie 文件
scripts/vocal-detect/run.ps1 -Cookies C:\path\cookies.txt
# 当前视频完成后暂停
New-Item outputs/vocal-detection/stop.request -ItemType File -Force
# 恢复前移除暂停标记，再运行
Remove-Item -LiteralPath outputs/vocal-detection/stop.request
```

Ctrl+C 可立即中断；已完成结果保留。崩溃或直接关闭窗口可能遗留 `run.lock`，确认没有检测进程后再删除该锁。正常退出自动清除。不要同时开启多个实例。

## 输出

`outputs/vocal-detection/queue.json`：本次候选队列及曲库版本。

`results.csv` / `results.json`：每条记录 ID、URL、on/off 结果、是否建议试听、人声能量、异常信息及试听秒数。错误记录结果留空，不会被当成 off。

`progress.json`：当前条目和队列位置。`background.json`：后台进程 ID 及日志文件路径。

`audio/<哈希>/`：源音频、`vocals.mp3` 人声试听、逐秒数据 `analysis.json` 及下载日志 `download.log`。中间 WAV 在成功后清理。磁盘不足 3 GiB 时停止新任务。

## 检测方法与限制

yt-dlp 下载音频，FFmpeg 转为 44.1 kHz 双声道；Demucs htdemucs 分离人声，整首以 30 秒为块运行以控制内存，默认 CPU 两线程。CPU 版 PyTorch 无需显卡；首次模型下载存于项目 `.tools/vocal-models`。

比较非静音秒的人声与原音频能量。默认阈值 -18 dB，75 分位达到阈值且至少 20% 活跃时段达到阈值时输出 on，其余输出 off。临界或零散人声标记 `needsListening`。这些是尚未在本曲库校准的启发式参数，不是准确率或概率。和声、乐器泄漏、电子人声、30 秒块边界都可能影响判断；人声较强的 off 伴奏尤其需要试听。

已完成条目按 ID 与 URL 跳过；URL 变化会重新处理。同 URL 源站替换内容不能自动发现。调整模型或阈值后，应换一个结果目录或备份并移走旧结果，避免复用旧判断。现阶段只返回建议，不自动覆盖网站标签。

筛选和静音/明显人声规则验证：` .tools/vocal-env/Scripts/python.exe scripts/vocal-detect/test_workflow.py`。

工具来源：[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[Demucs](https://github.com/facebookresearch/demucs)。

## 可选 voice_instrumental 试验

`setup-voice-experiment.ps1` 安装 Windows CPU TensorFlow/Librosa 和官方 MusiCNN + voice_instrumental 模型，不改变现有批量工作流。

```powershell
scripts/vocal-detect/setup-voice-experiment.ps1
.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/try_voice_instrumental.py
# 指定本地音频也可以：
.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/try_voice_instrumental.py path/to/audio.m4a
```

默认扫描已下载的 source 音频，输出 `outputs/voice-instrumental-test.json`。默认 `--profile official-defaults`：187 帧窗口、93 帧步长（约 3 秒窗口、1.488 秒步长）、丢弃不完整尾窗、64 条批大小、左右声道算术平均、全部窗口平均。`--profile legacy` 可复现原不重叠/补零/FFmpeg 单声道/非静音窗口平均方式。CPU 两线程，模型在一次运行内复用；首次 Librosa/Numba 初始化会增加特征提取耗时。

预处理按 MusiCNN 官方参数实现。2026-10-11 已用官方 Essentia.js 0.1.3 的 C++/WASM `TensorflowInputMusiCNN` 核对 28 个静音、常量、正弦、噪声和真实音频帧，96 维特征最大绝对差约 7.94e-5，平均差约 4.34e-6。仅验证帧特征，未逐值核对原生音频重采样和流式切帧。`audit_frontend.py/.mjs` 和 `outputs/voice-frontend-audit/report.json` 保存验证；参考包在 `.tools/voice-reference-js/package`。试验结果和原 Demucs 结果分别保存。

模型元数据和权重：[MusiCNN](https://essentia.upf.edu/models/feature-extractors/musicnn/msd-musicnn-1.json)、[voice_instrumental](https://essentia.upf.edu/models/classification-heads/voice_instrumental/voice_instrumental-msd-musicnn-1.json)。模型许可见 Essentia 官方说明（CC BY-NC-SA 4.0）。

2026-10-11 本机试验：完整 322–367 秒音频在模型已加载且前端初始化后约 3.0–3.6 秒处理完。一次运行首个文件另有初始化开销，首次特征提取耗时约 27.6 秒。原 Yes! BanG Dream! 得到 on 建议；STAR BEAT! On 对照分数约 0.937，两个源站标为 Off 的对照也得到 on 建议，平均 voice 分数分别约 0.759、0.662，均标记 needsListening。标签来自源站/曲库，未经独立人工试听确认，不能据此估算准确率；结果说明该模型暂不适合直接替代卡拉 OK on/off 标签检测。原工作流和后台停止状态保持不变。完整报告：`outputs/voice-instrumental-test-warm.json`。

后续官方默认参数复测：旧 FFmpeg 单声道比左右声道平均实测高 3.0103 dB，已修正；原 Yes! BanG Dream! 分数 0.780，On 对照 0.924，两个 Off 对照分别 0.787、0.576，仍均建议 on。已加载模型的单首处理约 5.9–7.0 秒（重叠窗口约增加一倍推理）。报告：`outputs/voice-instrumental-official-defaults.json`。模型输出是 voice/instrumental，不区分主唱与和声。平均分数 0.5 分类相当于二分类平均概率 argmax；人工复核阈值 .2/.8 是我们自定，未经校准。不要仅为了让这几个样本通过而提高阈值。

## 可选 PANNs 试验

新样本 200 首流水线验证：执行 `benchmark_panns_200.py`，4 路下载、单模型通过 `try_panns.py --stdin --stream --threads 4` 常驻处理；音频路径经 stdin 持续输入，下载与推理重叠，支持复用已下载文件。排除此前 20/100 首测试歌曲、待审核、双标签、不可用、合集及明确和声标记，每类歌曲去重，按固定种子选取 On/Off 各 100。输出 `outputs/panns-benchmark-200`；`report_panns_200.py` 验证完整性并生成报告。2026-10-11 本机完成：网站 On 中 96 自动 On、4 复核；网站 Off 中 85 自动 Off、1 自动 On、14 复核。自动结果与网站标签分歧 1 首（EXPOSE “Burn out!!!” Live）。流水线 1303.2 秒，累计单首处理 1232.0 秒，平均 6.16 秒/首，Python 模型主进程峰值 1007.6 MiB，不含下载与解码子进程。参数未调整；网站标签未人工核验，分歧需试听，不能视为已证实错误标注。原后台队列未启动，未回写网站。

服务器输入方案本机验证：`try_panns.py --stream --threads 1` 使用 10 秒有界 PCM 管道读取，只保留逐秒 Singing 和 RMS，不把整首音频载入内存。默认普通模式不变，`--stream` 与 `--whole-song` 互斥。4 首独立进程对照：普通双线程峰值 1061.5 MiB、处理 28.77 秒；流式双线程 1005.6 MiB、32.40 秒；流式单线程 1005.7 MiB、54.01 秒。双线程逐秒结果完全一致，单线程最大浮点差异 4.47e-8，全部判定与占比一致。峰值仅为主 Python 进程，不含 FFmpeg 或网站，无法据此保证 1.87 GiB 服务器稳定共存。详见 `outputs/panns-stream-validation.md`；运行 `validate_panns_stream.py` 可重验保存的三组报告。

解码优化（2026-10-11）：下载保留原始压缩音频，无中间 WAV。`try_panns.py` 将原来的 FFmpeg 双声道 32 kHz 输出、NumPy 左右平均改为 FFmpeg 先保持同样的 float32 双声道重采样，再用 `pan=mono|c0=0.5*c0+0.5*c1` 取平均，直接通过管道传单声道 float32。管道数据量减半，减少 Python 内存复制。4 首各重复 3 次的中位解码耗时由 0.33–0.37 秒降至 0.21–0.27 秒，输入逐点一致；报告见 `outputs/panns-decode-comparison.json`。KING 完整模型复测的逐秒结果与原基准完全一致，见 `outputs/panns-decode-smoke.json`。不要直接用默认 `-ac 1` 替换：默认混音增益与左右算术平均不同。

当前采用标准（用户于 2026-10-11 确认）：配置见 `panns-policy.json`，判定函数为 `panns_policy.predict(mean, coverage)`。依次执行：Singing mean ≤ 0.004 为 Off；mean ≥ 0.03 为 On；灰区中 mean ≥ 0.01 且疑似演唱占比严格 > 60% 为 On（恰好 60% 仍待复核）；其他待复核。占比使用每秒 Singing ≥ 0.005 的活跃时长 / 全部活跃时长，活跃为 RMS > −50 dBFS，尾秒按实际长度计。不使用连续演唱时长，不做响度归一化，保持 32 kHz 左右声道平均、10 秒分块。已有 100 首按该策略为 47 On、44 Off、9 待复核，自动结果与未人工核验的网站标签无分歧。历史实验参数保留用于复现；本次选择未启动队列或改写网站标签。

运行 `scripts/vocal-detect/setup-panns.ps1`，然后执行：

```powershell
.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/try_panns.py outputs/voice-instrumental-reference/on.m4a outputs/voice-instrumental-reference/off.m4a outputs/voice-instrumental-reference/off-alt.m4a outputs/vocal-detection/audio/385ab0e0f0debc2cfdd2/source.m4a
```

使用官方 `Cnn14_DecisionLevelMax_mAP=0.385` 逐帧事件检测权重，MD5 `70539c43c18b6a289b3199c503a82c5a`；32 kHz、左右声道算术平均、10 秒分块、CPU 两线程。类别表来自官方 AudioSet 仓库，保存在项目中，避免上游包向用户主目录下载。支持 `--device cuda`，需事先安装 CUDA 版 PyTorch。此脚本不启动批量队列、不修改网站标签。

2026-10-11 四首本机全曲测试：Singing 活跃秒平均分 On 对照 0.03719、Off 对照 0.000844、Off-alt 对照 0.002049、原 Yes! BanG Dream! 0.06397。每首约 12–15 秒（不含模型导入/加载），相比 voice_instrumental 两个 Off 分数明显降低；但 On 也低于 0.5，不能沿用通用 0.5 阈值。男声、女声等子类别同样记录。这里只展示分数分离，不能用四个未经独立人工核验的样本估算准确率或校准生产阈值。Singing 包括伴唱，主唱与和声仍需额外验证；分块边界也会影响分数。

完整逐秒分数、建议试听时间及耗时：`outputs/panns-test.json`。官方实现：[panns_inference](https://github.com/qiuqiangkong/panns_inference)，权重及校验：[Zenodo](https://zenodo.org/records/3987831)。

20 首扩展测试：执行 `batch_panns.py` 从在线曲库按 API 顺序各下载 10 首 On / Off，排除待审核和双标签条目，每组去重歌曲版本；下载失败会选替补，支持复用已下载文件。结果保存在 `outputs/panns-benchmark-20`，执行 `summarize_panns.py` 生成 CSV 和汇总。2026-10-11 本批 On 平均 Singing 分数范围 0.03980–0.13685、Off 0.000645–0.003211；试验阈值 0.01 得到 10/10 On、10/10 Off 与网站标签一致，排序 AUC 1.0。样本偏向 BanG Dream，未人工核验，不代表总体准确率。平均单首处理 9.824 秒；Windows 检测进程峰值 Working Set 1170.844 MiB。服务器配置与评估详见该目录的 `server-assessment.md`；未在 ECS 上运行模型。

### 50 On / 50 Off 的分组校准与测试

```powershell
.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/benchmark_panns_100.py
.tools/vocal-env/Scripts/python.exe scripts/vocal-detect/test_panns_calibration.py
```

只在本机运行，不改导入逻辑、不写网站标签、不启动原后台队列。输出目录为 `outputs/panns-benchmark-100`。同一首歌配对 On / Off，共 50 首歌曲、100 个音频；按 trackId 分组，30 对用于校准，20 对保留测试，标准化标题在整个样本集去重。排除先前 20 首已观察样本的歌曲，固定随机种子 20261011，按项目轮转抽样，单个演唱者最多 4 首、每类单个上传者最多 8 个视频。选取有双版本的歌曲有自身选择偏差，不能代表所有曲库条目。

从现有标签、标题、说明，以及下载后的源站标题/说明过滤明确的和声、ハモリ、コーラス、backing vocals 等标记；处理常见“无和声／コーラスなし”否定形式。无标记仅表示文字中未发现，不能证明无和声。网页和曲库标签没有独立人工核验；导出的 `manual-review.csv` 留有人工标签、和声及备注列。

预处理固定为 32 kHz、左右声道平均、全曲连续 10 秒分块、不调响度、RMS 大于 -50 dB 的活跃秒参与汇总。只比较 Singing 的活跃秒平均值与 90 分位值；在校准集上选择自动结果零标签分歧、覆盖率最高的方案，平分时优先平均值。分数低于下阈值为 Off、高于上阈值为 On、中间待复核。参数先保存到 `parameters.json`，之后才对测试集推理，代码禁止测试结果存在后重新校准。校准报告哈希和模型哈希写入参数，评估时检查是否一致。

报告区分标签一致率、自动覆盖率、On 漏判、Off 误判和待复核数；同时评估之前 0.01 单阈值在测试集上的表现。`REPORT.md`、`summary.json`、`results.csv`、`review.json` 和逐秒推理报告保存完整结果。`download-progress.json`、`exclusions.json` 保存筛选和替补记录。人工核验和更多新曲验证完成前，参数仅适合作为建议标签的起点。

2026-10-11 已完成：样本覆盖 32 个版本演唱者标识、42 个上传者，BanG Dream 38 个音频、LoveLive 26 个、未分类 36 个。选择 Singing 活跃秒平均分，Off 阈值 0.004502068857337368、On 阈值 0.02933275315058873，中间复核。校准集自动判定 48/60、复核 12；保留测试集自动判定 30/40、复核 10，自动结果均与曲库标签一致。全部 78/100 自动判定、22 个复核。旧 0.01 单阈值在全部 100 首有 4 个标签分歧（On→Off 2、Off→On 2），均发生于校准集；测试集旧阈值亦全部一致，不据此重调参数。平均单首 9.19 秒，峰值进程 Working Set 1172.4 MiB。参数文件创建时间 02:45:57，测试报告首次创建 02:46:13，参数未更改。100 个源音频压缩文件 SHA-256 各不相同，不保证没有重编码近似重复。结论仍属于未人工核验的参考标签测试。

整曲输入实验：`try_panns.py --whole-song --output outputs/panns-whole-song-test.json ...` 将整首音频一次送入模型，不切分、不补尾窗；默认仍为 10 秒分块。2026-10-11 本机 CPU 两线程，同一对 322 / 336 秒 On / Off 音频，整曲处理 9.51 / 10.25 秒，随后独立进程分块对照为 9.41 / 9.96 秒，模型导入/加载另计（约 6.5–8 秒）。整曲峰值 Working Set 2866.6 MiB、分块 1152.5 MiB，约 2.5 倍；没有显示速度优势。Singing mean 整曲 0.036520 / 0.000823，分块 0.037188 / 0.000844，分块结果与原对照一致。仅两个本机样本，不能证明整体性能或准确率；整曲模式需要另行验证阈值，不改已冻结的 100 首基准。对照报告 `outputs/panns-whole-vs-chunk.json`。

组合探索：执行 `try_panns_combinations.py`，只读取已有 100 首逐秒结果，输出独立目录 `outputs/panns-benchmark-100-combinations`。原 mean 参数与预测保持原样，只补判灰区。校准集上搜索秒级门槛、活跃时段演唱占比、最长连续段和 mean 的三条件合取；每条补判规则要求至少 3 个目标类灰区样本支持且零校准标签分歧，并要求存在相反类别灰区对照。尾秒按实际长度计时，静音、低分和时间缺口打断连续段。`test_panns_temporal.py` 验证这些边界及缺对照保护。

2026-10-11 探索结果：秒级门槛 0.005；灰区样本 mean ≥ 0.01、占比 ≥ 50%、最长连续段 ≥ 20 秒时补判 On。没有足够 Off 灰区支持样本来拟合额外 Off 规则。校准复核 12→4、原已见测试集复核 10→6，全部复核 22→10，自动判定 78→90，新增 12 个 On 与网站标签一致。初始 5 折补充检查出现 2 个 Off→On，来自一个训练灰区无相反类别对照的折；加入“缺相反类别对照不拟合”保护后，逐折重拟合自动 54/60、复核 6、标签分歧 0。初始结果也保存，避免隐去探索历史。原 mean 基线仍来自全部校准样本，原测试集此前已见，结果不可视为完整独立交叉验证或新独立测试；需要新歌曲及人工核验后再采用。无重新推理、无网站标签修改。

2026-10-11 用户将当前灰区 On 占比条件由 ≥50% 调整为严格 >60%。重用已保存分数，无需下载或推理：原 100 首为 46 On / 44 Off / 10 复核；新 200 首为 89 On / 85 Off / 26 复核，自动标签分歧均为 0。原 200 首唯一分歧 EXPOSE “Burn out!!!” Live 转为待复核，同时 7 首网站 On 也转为待复核。历史 50% 实验文件保持原样，新结果见 outputs/panns-policy-60-summary.json 与 panns-policy-60-100/200。由于新 200 首已用于规则修订，不能再视作修订后策略的独立验证。服务器试验目录 /opt/nicokara-vocal-test-20261011 的参数与判定函数已同步，60% 边界及保存结果重算检查通过，网站健康正常。
