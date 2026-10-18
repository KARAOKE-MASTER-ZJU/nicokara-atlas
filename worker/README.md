# Worker 与上游接口导航

本目录保留搜索与上游接口逻辑及旧 Cloudflare 兼容入口；部分模块也由本地/ECS 使用，不等于当前网站整体运行在 Cloudflare。生产和历史入口状态见[根说明](<../README.md>) 与[ECS 运维记录](<../server/README.md>)。

| 文件 | 职责 |
| --- | --- |
| [index.js](<index.js>) | 上游搜索/资源接口与兼容 Worker 入口 |
| [upstream.mjs](<upstream.mjs>)、[visitor-session.mjs](<visitor-session.mjs>) | 上游请求、访客会话处理 |
| [search-policy.mjs](<search-policy.mjs>)、[search-results.mjs](<search-results.mjs>) | 搜索策略、分页结果读取 |
| [collection.mjs](<collection.mjs>)、[source-import.mjs](<source-import.mjs>) | 合集与来源页面读取 |
| [video-weight.mjs](<video-weight.mjs>) | 视频权重计算 |
| [search-rules.mjs](<search-rules.mjs>) | 由[共享规则](<../shared/README.md>) 生成的副本，不直接编辑 |
| [legacy-redirect.js](<legacy-redirect.js>) | 旧站跳转实现，保留兼容/回滚代码不代表已开放入口 |

服务端持久任务、队列和 API 分别位于 [server/resources](<../server/resources/>)、[server/http](<../server/http/>)；跨端纯规则源文件在 [shared/rules](<../shared/README.md>)。新增模块核对调用端、上游请求约束与[运行时清单](<../config/runtime-files.json>)，不要因目录整理改变请求策略或部署目标。检查既包含相邻领域测试，也包含 [tests/unit](<../tests/unit/>) 的回归，见[测试导航](<../tests/README.md>)。
