# 共享规则

Vue、服务端和 Worker 直接导入 [rules](rules/) 中的模块。修改这一份源码即可，没有浏览器或 Worker 的生成副本。

| 要改什么 | 模块 |
| --- | --- |
| 标题边界、关键词、资源身份 | [search-rules.mjs](rules/search-rules.mjs) |
| 导入归属、候选和分 P 标题处理 | [new-resource-rules.mjs](rules/new-resource-rules.mjs)、[resource-attribution.mjs](rules/resource-attribution.mjs) |
| Vocal 标签、互斥标签与时长筛选 | [tag-rules.mjs](rules/tag-rules.mjs) |
| 备份结构、增量变更、同名核对 | [backup-data.mjs](rules/backup-data.mjs)、[library-changes.mjs](rules/library-changes.mjs)、[import-review.mjs](rules/import-review.mjs) |
| 点歌标题规范 | [ktv-title.mjs](rules/ktv-title.mjs) |

新增服务端或 Worker 会加载的模块时，更新[发布清单](../config/runtime-files.json)，运行领域测试与 `npm run build`。
