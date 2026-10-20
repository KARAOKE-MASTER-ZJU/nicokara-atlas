# 点歌及批量点歌

单首点歌仍使用 `POST /api/ktv/song`。批量点歌由浏览器一次调用 `POST /api/ktv/batches` 提交 `{id,items}`，其中 `id` 为随机 UUID，每个 item 与单首输入相同：`roomId`、房间 `uuid`、固定 `requestId` 和 `song`。单批 1–1000 首，仅接受同一房间且不重复的歌曲/请求编号。

服务器将任务写入 PostgreSQL `ktv_batches` 后返回 202。网页显示“服务器批量点歌”后可关闭，ECS 独立逐首检查资源并提交，歌曲间至少间隔 1 秒。每首保存成功/失败和完成位置，服务重启继续；未确认结果最多尝试 3 次，固定歌曲 ID 与 request-id 配合原有平台查询避免重放重复加入。房间更换时停止后续歌曲；无效资源标记失败并继续下一首。

重复提交同一批次 ID 和相同歌曲返回原任务；相同 ID 不同内容返回 409。浏览器先保存请求编号，网络中断后重复确认同一批次。`GET /api/ktv/batches?id=<UUID>` 返回总数、进度、成功/失败及逐首结果，浏览器只轮询进度，重新打开同一浏览器后恢复最后一批。失败资源保留原歌曲/请求编号供再次选择重试。只有服务器已确认接收后，关闭网页才能保证整批继续。

沿用现有点歌免账号登录的访问方式，批次随机 UUID 是查询凭证；响应不暴露房间昵称、链接或原始提交正文。队列最多同时接受 100 批，使用 PostgreSQL advisory lock 防止多进程并行消费。批次只读写点歌队列表，不修改曲库、账户或收藏。

检查：`node --test server/ktv/ktv.check.mjs server/ktv/ktv-batches.check.mjs`；构建后 `node tests/browser/ktv-browser.check.mjs` 验证整批提交、关闭和重新打开网页及失败重试。`server/ktv/ktv-batches.pg-check.mjs` 在会话临时表与模拟平台中验证持久化、重复提交、逐首执行和中断恢复，不向真实房间点歌。
