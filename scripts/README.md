# 脚本导航

日常继续使用[根 README](<../README.md>) 的 npm 命令；顶层启动、构建、测试和部署入口保留原路径，分类目录承载内部实现或专项工具。

| 目录 | 用途 |
| --- | --- |
| [build](<build/>) | 浏览器拼接、规则/数据生成、直出资产与 ECS 打包 |
| [dev](<dev/>) | 本地配置、API 代理和 npm 启动兼容工具 |
| [verify](<verify/>) | 人工浏览器/线上核验及历史布局检查，不属于默认离线测试集 |
| [diagnostics](<diagnostics/>) | 诊断、性能实验、上游探测和预览 |
| [maintenance](<maintenance/>) | 曲库审计、导出和人工维护；先核对输入与写入范围 |
| [metadata](<metadata/README.md>) | 元数据采集、审计、本地预览及服务器更新 |
| [vocal-detect](<vocal-detect/README.md>) | 人声检测依赖与实验工具 |
| [legacy](<legacy/README.md>) | 一次性历史迁移与修复，不作为当前开发入口 |

- [build.mjs](<build.mjs>)、[prepare-browser.mjs](<prepare-browser.mjs>) 等入口调用分类后的实现；前端顺序只认 [browser-app 清单](<../config/browser-app.json>)，生产文件只认 [runtime-files 清单](<../config/runtime-files.json>)。
- 默认测试集中到 [tests/unit](<../tests/unit/>)，浏览器与启动检查见[测试导航](<../tests/README.md>)；采集领域检查仍与采集脚本相邻。
- 运行验证、诊断和维护前先读脚本的目标地址、输入、模拟范围及写入开关；所在分类不保证只读或离线，不使用生产凭据运行自动化测试。
- 新增工具按职责归类，若属于运行时依赖须更新发布清单；不要无故改动已有 npm/运维命令。详见[新增模块步骤](<../docs/architecture.md#新增模块步骤>)。
