# Cloudflare 入口

[index.ts](src/index.ts) 接入 Cloudflare 缓存、`waitUntil` 和静态资源绑定。B 站的搜索、来源和视频逻辑由 [@atlas/bilibili](../../packages/bilibili/src/) 提供，Node 与 Worker 共用。`legacy-redirect.ts` 保留旧站 308 跳转，ECS 不运行这两个入口。[ECS 运维](../server/README.md)

在仓库根安装 workspace 后运行下面的命令。主配置读取同一个根 `dist/`，Linux 和 Windows 都直接使用仓库里的配置。`typecheck` 会从两份 Wrangler 配置生成绑定类型，不需要提交生成文件。两条 dry-run 都不会发布。

```sh
pnpm -r --filter=@atlas/bilibili... run build
pnpm --filter=@atlas/web run build
pnpm --filter=@atlas/worker run typecheck
node apps/worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.jsonc --outdir outputs/worker-check
node apps/worker/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config wrangler.redirect.jsonc --outdir outputs/worker-redirect-check
```
