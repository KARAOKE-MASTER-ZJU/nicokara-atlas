# 历史工具

这些脚本保留一次性迁移与修复的实现记录，依赖当时的 `outputs/` 数据或源码锚点，不属于开发、CI 或 ECS 发布入口。

- `prepare-audit-tags.mjs` / `prepare-exact-homonyms.mjs`：2026-10-10 数据审阅计划生成器。
- `../metadata/prepare-bandori-covers-run.mjs`：依赖旧双发布目录的邦多利翻唱预览与应用生成器，不随当前 ECS 包发布。
- `llfans-output.check.mjs`：历史采集输出的人工审计，需要先准备相应输出文件。

日常检查使用 `pnpm test`；当前曲库只读导出使用 `node tests/helpers/read-published-library.mjs`。复用历史逻辑时应改造成有明确输入与回归测试的工具。
