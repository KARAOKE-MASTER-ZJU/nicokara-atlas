# 歌曲发布时间

曲库 Track 的可选 `releaseDate` 保存 `{date,source,sourceUrl,basis}`，日期为严格的 `YYYY-MM-DD`。`basis=song-release` 表示来源明确的歌曲发布日期，`earliest-known-disc` 表示可确认的最早来源唱片发行日，页面会区别标注。晚于北京时间当天的日期显示“预计”。缺失字段或 `null` 显示未知；未归类资源不显示歌曲日期。

LL-Fans 优先使用歌曲的 `releasedOn`（采集记录 `song_released_on`）；缺失时才取所选版本已知唱片中最早的有效发行日。歌曲级日期不会被所选版本的较晚发行日替换。其他来源尚未验证的发行日期保留未知；Bestdori 的游戏实装时间、视频投稿时间和曲库入库时间均不用于歌曲发布时间。

LL 导入和通用元数据导入会补充已有歌曲日期。自动更新只修改同一来源的自动日期；编辑歌曲信息时填写或修正的日期保存为 `source=manual`，清空日期保存为 `null`，两者均不会被后续来源同步覆盖。来源链接允许 HTTP/HTTPS，导入和备份校验会拒绝无效日期与不安全链接。

已有库的补充仅按来源 ID、明确的 `library_entity_id` 或 `additionalIds` 关联，不按同名猜测。服务器命令默认只预览；`--apply` 在锁定主曲库行的事务中先保存恢复快照，再修改日期并更新曲库版本，不创建资源搜索任务，不修改账号、收藏、歌曲名称和资源。

```sh
node scripts/metadata/song-release-backfill.mjs
node scripts/metadata/song-release-backfill.mjs --apply
node --test server/song-release.check.mjs
```

需要服务器现有 `DATABASE_URL`；使用生产部署的环境配置。采集侧保留来源证据，浏览器同步、导出备份和历史快照随曲库一起保存该字段。
