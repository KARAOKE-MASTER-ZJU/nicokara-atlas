# 共享模块

浏览器、ECS 和 Worker 使用 `@atlas/shared/rules/*` 导入同一份规则。包体限额和 gzip 解包只在 Node 使用，由 ECS 和本地代理从 `@atlas/shared/node/request-body.mjs` 导入。

| 要改什么 | 模块 |
| --- | --- |
| 标题边界、关键词和资源身份 | [search-rules.mjs](rules/search-rules.mjs) |
| 导入归属、候选和分 P 标题 | [new-resource-rules.mjs](rules/new-resource-rules.mjs)、[resource-attribution.mjs](rules/resource-attribution.mjs) |
| Vocal 标签及筛选 | [tag-rules.mjs](rules/tag-rules.mjs) |
| 备份结构、增量变更和同名核对 | [backup-data.mjs](rules/backup-data.mjs)、[library-changes.mjs](rules/library-changes.mjs)、[import-review.mjs](rules/import-review.mjs) |
| 点歌标题 | [ktv-title.mjs](rules/ktv-title.mjs) |

新增跨包调用时在调用方声明 workspace 依赖，核对本包的 [exports 与 files](package.json)。ECS 随生产依赖携带本包，不在 [运行时清单](../../ops/ecs/release-files.json) 重复列出规则。运行 `pnpm test` 与 `pnpm run build`。
