# 共享模块

浏览器、ECS 和 Worker 使用 `@atlas/shared/rules/*` 导入同一份规则。包体限额和 gzip 解包只在 Node 使用，由 ECS 和本地代理从 `@atlas/shared/node/request-body` 导入。

| 要改什么                                   | 模块                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 曲库数据结构与写入操作                     | [catalog.ts](src/rules/catalog.ts)                                                                                     |
| 标题里的曲名边界、卡拉 OK 关键词、搜索变体 | [search-rules.ts](src/rules/search-rules.ts)                                                                           |
| 收录时「像不像卡拉 OK」（待入库）          | [karaoke.ts](src/rules/karaoke.ts)                                                                                     |
| 按标题判断 On / Off Vocal                  | [tag-rules.ts](src/rules/tag-rules.ts)                                                                                 |
| 人声检测的判定阈值（工作程序打分、本站判） | [vocal.ts](src/rules/vocal.ts)                                                                                         |
| B 站搜索结果里合集的分 P 归属（找资源）    | [new-resource-rules.ts](src/rules/new-resource-rules.ts)、[resource-attribution.ts](src/rules/resource-attribution.ts) |
| 点歌标题                                   | [ktv-title.ts](src/rules/ktv-title.ts)                                                                                 |

新增跨包调用时在调用方声明 workspace 依赖，核对本包的 [exports 与 files](package.json)。ECS 随生产依赖携带本包，不在 [运行时清单](../../ops/ecs/release-files.json) 重复列出规则。运行 `pnpm test` 与 `pnpm run build`。
