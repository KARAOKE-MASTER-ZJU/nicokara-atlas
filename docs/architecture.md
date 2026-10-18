# 架构与目录导航

本次只重组目录及引用路径，不改变业务逻辑、默认 npm 命令或部署方式。入口与开发配置见[根 README](<../README.md>)。

## 常见需求速查

| 要做什么 | 从哪里开始 |
| --- | --- |
| 修改页面状态、筛选、渲染与交互 | [src/app/core](<../src/app/core/>) |
| 修改曲库编辑、存储、历史、标签、原唱或备份界面 | [src/app/library](<../src/app/library/>) |
| 修改录入、来源导入与资源人工核对界面 | [src/app/imports](<../src/app/imports/>) |
| 修改账户和同步冲突界面 | [src/app/sync](<../src/app/sync/>) |
| 修改任务、进度轮询与定时配置界面 | [src/app/tasks](<../src/app/tasks/>) |
| 修改房间连接与点歌界面 | [src/app/ktv](<../src/app/ktv/>) |
| 修改布局、资源样式与主题 | [src/styles](<../src/styles/>) |
| 修改 API 路由、请求体或数据库基础设施 | [server/http](<../server/http/>)、[server/db](<../server/db/>) |
| 修改登录、收藏、审计或曲库保存 | [server/accounts](<../server/accounts/>)、[server/library](<../server/library/>) |
| 修改资源搜索、导入、检查、队列与限速状态 | [server/resources](<../server/resources/>) |
| 修改来源曲库、元数据、歌曲同名核对与采集 | [server/metadata](<../server/metadata/>)、[scripts/metadata](<../scripts/metadata/README.md>) |
| 修改原唱查询或点歌服务 | [server/originals](<../server/originals/>)、[server/ktv](<../server/ktv/>) |
| 修改定时/订阅调度、任务历史或人声后台 | [server/schedules](<../server/schedules/>)、[server/tasks](<../server/tasks/>)、[server/vocal](<../server/vocal/>) |
| 修改上游请求、搜索策略或资源权重 | [worker](<../worker/README.md>) |
| 修改跨端搜索匹配、新资源与标签规则 | [shared/rules](<../shared/README.md>) |
| 找构建、启动、人工验证、诊断或维护工具 | [scripts](<../scripts/README.md>) |
| 增加回归测试或查测试数据 | [tests](<../tests/README.md>)；服务端领域检查与模块相邻，跨模块数据库检查在 [server/tests](<../server/tests/>) |

## 运行与构建边界

- 浏览器源码位于上述六个职责目录，按 [config/browser-app.json](<../config/browser-app.json>) 的显式顺序拼接为 [standalone.js](<../src/standalone.js>)。这是经典脚本的组织方式，仍共享作用域与既有全局入口，不是 ESM 隔离，也不按目录名自动排序。
- [src/styles](<../src/styles/>) 保留基础、资源搜索、皮肤三个入口及原有层叠顺序；[src](<../src/>) 还保留适配器、类型与内置曲库等入口。
- [shared/rules](<../shared/README.md>) 的三份规则是源文件；浏览器规则及 Worker 搜索规则副本由[规则构建器](<../scripts/build/build-browser-tag-rules.mjs>) 生成，不分别维护。
- ECS 发布只复制 [config/runtime-files.json](<../config/runtime-files.json>) 明确列出的运行时文件。静态导入之外的动态文件读取、子进程入口和配套资源也要核对，不能以“在目录内”为由假定会打包。

## 为什么保留入口

[server](<../server/README.md>) 顶层保留 31 个入口、运维及配套文件，包括服务启动、后台 worker、备份恢复、人工维护、SQL、systemd/Nginx 配置和说明；已有命令与部署引用保持原路径。[scripts](<../scripts/README.md>) 顶层继续保留 npm、启动与部署等稳定入口，内部实现按职责归类，不要求使用者更换日常命令。

## 测试分类

- [tests/unit](<../tests/unit/>)：离线单元与回归；[tests/helpers](<../tests/helpers/>)：复用辅助工具；[fixtures](<../tests/fixtures/README.md>)：固定数据。
- [tests/browser](<../tests/browser/>)：浏览器交互、布局与外观；[tests/integration](<../tests/integration/>)：本地启动等集成检查。
- 服务端、元数据采集和 Worker 的领域检查仍可与源码相邻。默认发现器递归检查源码目录中的自动化检查，排除浏览器、真实数据库及依赖历史输出的人工项目；以 `npm run test:list` 的实际结果为准。
- 默认离线检查不需要生产凭据；真实数据库检查只能使用独立本机测试库，详见[测试说明](<../tests/README.md>)。

## 新增模块步骤

1. 按速查表放到现有职责目录，保持现有业务边界；仅路径调整时不要顺带修改逻辑。
2. 浏览器片段登记到 [config/browser-app.json](<../config/browser-app.json>)，保持初始化和依赖顺序；不要直接编辑生成入口。服务端/工具调整所有引用，并检查动态读取、URL、子进程和运维命令中的路径。
3. 新增生产运行依赖时更新 [config/runtime-files.json](<../config/runtime-files.json>)；共享规则修改源文件，通过现有构建流程生成副本。
4. 测试按分类放置；默认 Node 检查采用 `*.check.mjs` 和 `node:test`，需浏览器、数据库或历史输出的检查应明确归为人工入口，不能混入离线集。
5. 更新对应目录导航，运行 `npm run test:list`、相关测试及根说明列出的类型、Lint、构建和仓库检查；部署仍沿用现有入口和发布清单。
