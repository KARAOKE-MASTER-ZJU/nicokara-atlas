# 点歌及批量点歌

单首点歌仍使用 `POST /api/ktv/song`。批量点歌由浏览器一次调用 `POST /api/ktv/batches` 提交 `{id,items}`，其中 `id` 为随机 UUID，每个 item 与单首输入相同：`roomId`、房间 `uuid`、固定 `requestId` 和 `song`。单批 1–1000 首，仅接受同一房间且不重复的歌曲/请求编号。

2026-10-23 核对 [starfreedomx 平台协议](https://github.com/KARAOKE-MASTER-ZJU/ktv-song-web/blob/33f3c740c5e08f11867105921276bfa27dcb6a91/develop.md#添加歌曲)及[服务端实现](https://github.com/KARAOKE-MASTER-ZJU/ktv-song-web/blob/33f3c740c5e08f11867105921276bfa27dcb6a91/backend/src/ktvServer.ts)：`POST /api/addSong?roomId=...` 仅接受 `{song:{id,title,url,addedBy}}`，没有接受 `songs` 数组的批量接口。`request-id` 最长 40 字符，重复请求会返回 `duplicated: true`；本站使用 UUID，并查询房间里对应歌曲 ID 确认结果。旧 `/api/songOperation` 同样只接受单首歌曲，不用于覆盖整份歌单。

服务器将任务写入 PostgreSQL `ktv_batches` 后返回 202。网页显示“服务器批量点歌”后可关闭，ECS 每轮最多同时检查并提交 3 首，轮次间至少间隔 1 秒；对上游仍发送单首请求，以兼容现有平台。歌曲按平台实际处理顺序追加到队尾，不保证与选择顺序相同。每首完成后独立保存成功/失败结果，进度按已结束的歌曲数统计，服务重启时根据结果索引跳过已完成项。未确认结果每首最多尝试 3 次，固定歌曲 ID 与 request-id 配合平台查询避免重放重复加入。房间更换时等待当前最多 3 个请求结束，保留已成功的结果，将其余未完成项标记失败并停止；无效资源仅影响该首。

启动时为队列表兼容增加 `item_attempts` JSONB 字段，分别保存每首重试次数。旧版任务的结果及当前歌曲重试次数自动承接，不重置账户、曲库或已有任务。

重复提交同一批次 ID 和相同歌曲返回原任务；相同 ID 不同内容返回 409。浏览器先保存请求编号，网络中断后重复确认同一批次。`GET /api/ktv/batches?id=<UUID>` 返回总数、进度、成功/失败及逐首结果，浏览器只轮询进度，重新打开同一浏览器后恢复最后一批。失败资源保留原歌曲/请求编号供再次选择重试。只有服务器已确认接收后，关闭网页才能保证整批继续。

沿用现有点歌免账号登录的访问方式，批次随机 UUID 是查询凭证；响应不暴露房间昵称、链接或原始提交正文。队列最多同时接受 100 批，使用 PostgreSQL advisory lock 防止多进程并行消费。批次只读写点歌队列表，不修改曲库、账户或收藏。

在仓库根先执行 `pnpm run build:server`，再运行以下离线检查与独立 PostgreSQL 检查。前者覆盖房间更换、批次恢复与独立重试，后者用模拟点歌平台验证请求防重、并发与持久化，不向真实房间点歌。数据库配置见[测试入口](../../tests/README.md)。

```sh
node --test apps/server/test/ktv/ktv.check.mjs apps/server/test/ktv/ktv-batches.check.mjs tests/unit/vue-favorites-ktv.check.mjs
node --env-file=.env.test.local apps/server/test/ktv/ktv-batches.pg-check.mjs
```
