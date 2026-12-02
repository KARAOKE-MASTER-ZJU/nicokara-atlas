# 共享模块

浏览器、ECS 和 Worker 使用 `@atlas/shared/rules/*` 导入同一份规则。包体限额和 gzip 解包只在 Node 使用，由 ECS 和本地代理从 `@atlas/shared/node/request-body` 导入。

| 要改什么                     | 模块                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 标题边界、关键词和资源身份   | [search-rules.ts](src/rules/search-rules.ts)                                                                                                   |
| 导入归属、候选和分 P 标题    | [new-resource-rules.ts](src/rules/new-resource-rules.ts)、[resource-attribution.ts](src/rules/resource-attribution.ts)                         |
| Vocal 标签及筛选             | [tag-rules.ts](src/rules/tag-rules.ts)                                                                                                         |
| 备份结构、增量变更和同名核对 | [backup-data.ts](src/rules/backup-data.ts)、[library-changes.ts](src/rules/library-changes.ts)、[import-review.ts](src/rules/import-review.ts) |
| 点歌标题                     | [ktv-title.ts](src/rules/ktv-title.ts)                                                                                                         |

新增跨包调用时在调用方声明 workspace 依赖，核对本包的 [exports 与 files](package.json)。ECS 随生产依赖携带本包，不在 [运行时清单](../../ops/ecs/release-files.json) 重复列出规则。运行 `pnpm test` 与 `pnpm run build`。
