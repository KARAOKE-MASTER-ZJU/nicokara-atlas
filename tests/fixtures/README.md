# 固定测试数据

`published-library.json` 是原项目发布曲库的测试快照，用于验证资源保护、录入和浏览器恢复流程，不属于运行缓存。

此前快照位于 `outputs/filter-experiment/published-library-snapshot.json`；整理目录后移到这里，测试不再依赖临时输出目录。

需要另取快照时，执行 `node scripts/maintenance/read-published-library.ts <站点地址>`。结果写入 `outputs/library-snapshot.json`。
