# 后台 Vocal 标注

登录后打开「任务 → 资源操作」，选择已保存的歌曲或资源，点击「标注人声」。队列处理可检测的 B 站资源，保留分 P。进度卡显示阶段和剩余进度，关闭网页不影响队列。

`vocal_jobs` 保存队列和检查点。独立 `nicokara-vocal.service` 顺序执行下载与模型检测，CPU 亲和性为一个逻辑 CPU，模型线程数 1，内存限制 1250 MiB；内存不足时等待。重启从未完成资源继续，连续异常中断三次后跳过该资源。数据库结果写入和任务计数使用事务；写入前重新核对 URL 及标签，保留检测期间的手动修改。历史与账号审计一同保存。

下载使用 yt-dlp 原始音频；网页请求返回 412 时，通过正常的公开视频及播放接口取得指定分P的音频信息，仍由 yt-dlp 下载。需要登录或验证的资源记录失败，不强行标注。FFmpeg 流式转换为 32 kHz 单声道 float32，每 10 秒调用 PANNs，模型在同一任务内复用。明确含和声、异常长度及不完整音频保守标为待确认。

参数来自 `scripts/vocal-detect/panns-policy.json`：mean ≤ 0.004 为 Off；mean ≥ 0.03 为 On；其余 mean ≥ 0.01 且演唱占比严格 > 60% 为 On；否则为待确认。自动结果直接写入 `on`/`off`，移除未标注与待确认；不确定结果仅保留 `vocal-pending-confirmation`（Vocal待确认），移除其他人声状态。手动选择 On/Off 也移除待确认。

运行目录 `/var/lib/nicokara-vocal/audio` 仅保存当前资源的临时音频、下载元信息和分片。每项检测结果和任务进度写入数据库后，立即删除该资源的整个临时目录；失败、跳过、暂停及取消也经过同一 finally 清理，数据库写入失败后重试会重新下载和检测。不再保留单音频分数文件，结果及审计保留在数据库。磁盘不足 1 GiB 时停止新增下载并记录失败。PANNs 环境和权重在 `/opt/nicokara-vocal-test-20261011`；模型复用及 matplotlib、Numba 缓存保持。发布脚本安装服务并检查网站和队列服务，失败恢复上一版代码。

先执行 `pnpm run build:server`。默认 PostgreSQL 检查使用独立本机测试库，在会话临时表验证队列和标签状态。需要验证下载和模型时，按[人声检测环境说明](../../scripts/vocal-detect/README.md)准备 PANNs，再设置 `VOCAL_PIPELINE_TEST=1`、`VOCAL_TEST_URL`、`PANN_ROOT` 和 `VOCAL_WORK_DIR`。

```sh
node --test apps/server/test/vocal/vocal-jobs.check.mjs apps/server/test/vocal/vocal-files.check.mjs
node --env-file=.env.test.local apps/server/test/vocal/vocal-jobs.pg-check.mjs
```

2026-10-11：取消单条音频模型推理的 10 分钟超时限制，持续等待检测结果；仍支持手动取消和模型异常退出处理。音频下载超时及异常长度待确认规则保持原样。

2026-10-11：On Vocal、Off Vocal、未标注Vocal、Vocal待确认四种状态互斥；手动和批量标注任一状态移除其他状态，自动检测不确定时仅保留 Vocal待确认。

后台 Vocal 支持暂停/继续：暂停中止当前下载或推理，保留已完成进度；继续从未完成资源重试。资源检查在当前视频组完成并保存后停止，继续从下一组执行。
