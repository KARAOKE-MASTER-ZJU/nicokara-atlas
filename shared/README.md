# 共享规则导航

[rules](<rules/>) 保存四份规则源文件，目录重组不改变匹配、标签或资源处理策略。

| 源文件 | 职责 |
| --- | --- |
| [search-rules.mjs](<rules/search-rules.mjs>) | 搜索关键词、歌曲标题边界和资源身份等匹配规则 |
| [new-resource-rules.mjs](<rules/new-resource-rules.mjs>) | 新资源筛选、来源导入计划、候选匹配及标签处理 |
| [resource-attribution.mjs](<rules/resource-attribution.mjs>) | 视频与分 P 的歌曲标题提取、资源归属和字幕清理 |
| [tag-rules.mjs](<rules/tag-rules.mjs>) | Vocal/视频标签推断、互斥标签和时长筛选 |

修改源文件后使用现有 `npm run build` 或测试准备流程；[规则构建器](<../scripts/build/build-browser-tag-rules.mjs>) 生成 [src/search-rules.js](<../src/search-rules.js>)、[src/new-resource-rules.js](<../src/new-resource-rules.js>)、[src/vocal-tags.js](<../src/vocal-tags.js>) 和 [worker/search-rules.mjs](<../worker/search-rules.mjs>)。不要分别手改生成副本，已跟踪生成文件随源文件一起维护。

四份源文件已在[运行时清单](<../config/runtime-files.json>) 中；新增共享模块时核对调用方式、浏览器生成流程、发布清单与[测试分类](<../tests/README.md>)。这里只集中规则，不意味着所有端的运行环境或作用域已统一。
